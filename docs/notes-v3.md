# Notes d'architecture v3 — Préparation de la Séance 9 (Multi-instances & Redis)

> Inventaire de tout l'état conservé en mémoire d'un seul processus Node.js dans la **v3**, de son comportement derrière un répartiteur de charge avec deux instances, et de ce qui est perdu au redémarrage.

---

## 1. Inventaire de l'état en mémoire d'un seul processus

| État stocké en mémoire (`server/src/`) | Conséquence avec 2 instances derrière un répartiteur | Conséquence d'un redémarrage complet | Décision pour la Séance 9 |
| :--- | :--- | :--- | :--- |
| **Connexions Socket.IO (`io.sockets`)** | Chaque socket TCP/WS est physiquement terminée sur une seule instance ; le long polling initial échoue si les requêtes HTTP tombent sur des instances différentes sans *sticky sessions*. | Toutes les connexions sont coupées ; les clients se reconnectent automatiquement. | **Propre à chaque instance** (avec *sticky sessions* / `ip_hash` sur le répartiteur de charge pour Engine.IO). |
| **Salons Socket.IO (`adapter.rooms`)** | `io.to('room:general').emit(...)` ne diffuse qu'aux clients connectés à la même instance ; Alice (instance A) et Bob (instance B) ne reçoivent pas leurs messages mutuels. | Tous les abonnements sont perdus ; les clients rejoignent à nouveau via `room:join`. | **Partagé via `@socket.io/redis-adapter`** (Pub/Sub Redis entre toutes les instances). |
| **Présence par salon (`getRoomUsers`)** | Chaque instance ne voit que ses propres sockets : Alice (instance A) ne voit pas Bob (instance B) dans la liste des présents. | Liste reconstruite au fur et à mesure des reconnexions. | **Partagé** (`io.in(channel).fetchSockets()` via l'adaptateur Redis, ou ensemble Redis par salon). |
| **Historiques par salon (`histories`, `evictedUpToByRoom`)** | Les messages postés sur l'instance A n'apparaissent pas dans l'historique de l'instance B ; un client reconnecté sur B reçoit un historique incomplet ou incohérent. | Historique intégralement effacé (limite assumée en mémoire vive, mais survit à la perte d'une seule instance si dans Redis). | **Partagé dans Redis** (ex. `LIST` / `ZSET` ou `STREAM` borné par salon). |
| **Compteurs d'identifiants (`lastIdByRoom`)** | Les deux instances attribuent les mêmes numéros (`id: 1`, `id: 2`) indépendamment : collisions d'ID, dédoublonnage client cassé et reprise `afterId` impossible. | Compteur remis à `0` ; les clients doivent resynchroniser (`resynced: true`). | **Partagé dans Redis** (`INCR room:<id>:seq` atomique) pour garantir un ordre unique global par salon. |
| **Notes partagées (`notes`)** | Alice modifie la note sur A (version 1) pendant que Bob lit la version 0 sur B : divergence totale des versions et perte silencieuse des modifications. | Notes réinitialisées à la version `0` (texte vide). | **Partagé dans Redis** (hash/clé par salon avec mise à jour atomique via script Lua ou `WATCH`/`MULTI` pour le contrôle optimiste). |
| **Identifiant d'instance (`SERVER_INSTANCE_ID`)** | Deux instances ont deux UUID différents : chaque bascule d'une instance à l'autre déclencherait à tort un `resynced: true` comme si le serveur avait redémarré. | Nouvel UUID au redémarrage complet. | **Remplacé par un `clusterEpoch` stocké dans Redis** (stable tant que Redis reste vivant, changé uniquement si Redis redémarre). |
| **Cache d'idempotence (`recentClientIds`)** | Un client qui subit un timeout sur l'instance A puis renvoie le même `clientId` sur l'instance B provoque une **double publication** car B ignore que A l'a déjà traité. | Cache effacé au redémarrage. | **Partagé dans Redis** (`SET key value EX 600 NX` atomique). |
| **Seaux de débit (`messageRateLimiter`, `controlRateLimiter`)** | Chaque instance dispose de son propre seau : un utilisateur qui répartit ses requêtes sur 2 instances double son débit autorisé (et $N$ fois avec $N$ instances). | Seaux réinitialisés. | **Partagé dans Redis** (ou toléré localement en connaissance de cause, avec sur-allocation documentée $\times N$). |
| **Limite de connexions par utilisateur (`connectionLimiter`)** | Limite appliquée indépendamment par instance : un utilisateur peut ouvrir $5 \times N$ connexions au total. | Compteurs remis à zéro. | **Partagé dans Redis** (ou compteur par instance documenté comme limite connue). |
| **Indicateur de saisie (`typingByRoom`)** | L'expiration et l'état de saisie sont locaux à l'instance de l'émetteur ; les `typing:update` ne traversent pas les instances sans adaptateur Redis. | Effacé au redémarrage (acceptable car éphémère). | **Diffusion via adaptateur Redis** ; les timers locaux sur l'instance de l'émetteur restent acceptables car l'information est éphémère. |

---

## 2. Synthèse : ce qui doit être partagé vs local

- **Doit impérativement être partagé entre instances (Redis)** : compteurs d'IDs par salon, historiques des messages, notes partagées (avec mise à jour atomique), diffusion inter-instances (`@socket.io/redis-adapter`), présence multi-instances, cache `clientId` d'idempotence, `clusterEpoch`.
- **Peut survivre à la panne d'une instance Node.js (grâce à Redis)** : tout l'état stocké dans Redis (historiques, notes, séquences, `clientId`). En revanche, un redémarrage de Redis lui-même efface l'état en mémoire (limite assumée par le cahier des charges).
- **Peut rester propre à chaque instance** : les objets `socket` physiques et les minuteurs locaux de saisie (`typing:start` timeout). Les seaux de débit et compteurs de connexions peuvent soit être centralisés dans Redis, soit documentés comme limite par instance.
