# Analyse des menaces et plan de sécurité

> Document produit en **Séance 7** (à partir de `docs/notes-v2.md` et de la grille des 7 familles de menaces du cours) et maintenu à jour jusqu'à la livraison finale.

---

## 1. Grille d'analyse des menaces

| # | Menace | Famille | Acteur / Point d'entrée | Gravité | Mesure retenue | Preuve / Vérification | Échéance |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **M1** | **Usurpation d'identité** : un client choisit librement `auth.author` et parle au nom d'un autre utilisateur | Identité | Attaquant anonyme / Handshake Socket.IO | **Critique** | Comptes avec mots de passe hachés (`scrypt`), authentification `POST /api/login` délivrant un JWT `HS256` signé par `JWT_SECRET` (env, $\ge 32$ car.), vérifié dans `io.use()` ; `socket.data.user` issu uniquement du jeton | `scripts/check-v2.5.js` (refus jeton absent, malformé, expiré, mauvais secret, `alg: none` ; `author` forgé ignoré) | **Séance 7** |
| **M2** | **Accès non autorisé au salon réservé `staff`** (IDOR) | Autorisation | Utilisateur authentifié sans rôle / `room:join`, `message:send`, `note:update` | **Haute** | Règle d'accès centralisée (`canAccessRoom`, refus par défaut) vérifiée à l'entrée et à chaque émission ; `rooms:list` filtré selon les rôles du jeton | `scripts/check-v3.js` (`STAGE=1` : `bob` ne voit pas `staff` et reçoit `FORBIDDEN` sur `room:join` / `message:send`) | **Séance 8** |
| **M3** | **Détournement de connexion inter-sites (CSWSH)** : une page web tierce ouvre une connexion vers le serveur | Origine | Site tiers malveillant / Handshake HTTP & WebSocket | **Haute** | Liste blanche d'origines (`ALLOWED_ORIGINS`) vérifiée dans `allowRequest` (couvre WebSocket ET long polling) + option `cors` ; combinée au JWT explicite dans `auth` | `scripts/check-v2.5.js` (origine `https://evil.example` refusée en long polling et en WebSocket direct) | **Séance 7** |
| **M4** | **Charge utile malformée ou champs inattendus** pouvant faire planter un gestionnaire | Entrées | Utilisateur malveillant / Tous événements Socket.IO | **Haute** | Validation stricte par schémas **Zod** sur 100 % des événements entrants ; utilisation exclusive des données validées ; codes d'erreur stables sans fuite de détail interne | `scripts/check-v3.js` (`STAGE=2` : payload absent, non-objet, mauvais types, longueurs hors bornes refusés sans crash) | **Séance 8** |
| **M5** | **Flood / spam de messages** saturant l'Event Loop et les clients | Saturation | Utilisateur malveillant / `message:send`, événements répétés | **Haute** | Limitation de débit (*token bucket*) par utilisateur (`user.id`, tous onglets confondus) appliquée avant validation ; déconnexion après abus prolongé ; purge périodique des seaux | `scripts/check-v3.js` (`STAGE=2` : rafale au-delà du burst renvoie `rate_limited`, abus répété déconnecte la socket) | **Séance 8** |
| **M6** | **Épuisement par connexions multiples** (ouverture de centaines de sockets par un même compte) | Saturation | Utilisateur malveillant / Handshake Socket.IO | **Moyenne** | Limite du nombre maximal de connexions simultanées par utilisateur (`MAX_CONNECTIONS_PER_USER`) avec refus `too_many_connections` | `scripts/check-v3.js` (`STAGE=2` : dépassement de la limite refusé proprement) | **Séance 8** |
| **M7** | **Exécution de code HTML/JS chez les autres clients (XSS en direct)** | Contenu | Utilisateur malveillant / Texte de message ou note partagée | **Critique** | Rendu strictement textuel via interpolation Vue `{{ }}`, interdiction de `v-html` / `innerHTML` ; stockage du JWT uniquement en mémoire (jamais `localStorage`) | Inspection du code client (zéro `v-html`/`innerHTML`), test d'envoi `<img src=x onerror=alert(1)>` affiché en texte brut | **Déjà couvert (v2) + maintenu v2.5/v3** |
| **M8** | **Perte de messages après coupure réseau ou redémarrage serveur** | Fiabilité | Panne réseau / Redémarrage processus | **Haute** | Reprise ordonnée par `afterId` par salon dans `room:join`, détection de trou (`HISTORY_SIZE`) et de redémarrage (`serverInstanceId`) avec rechargement complet de l'historique et notification utilisateur | `scripts/check-v3.js` (`STAGE=3` avec `HISTORY_SIZE=10` : rattrapage normal, détection de trou, resynchronisation) | **Séance 8** |
| **M9** | **Publication en double lors d'un renvoi après timeout** | Fiabilité | Coupure entre traitement serveur et accusé / `message:send` | **Moyenne** | Idempotence par `clientId` (UUID généré côté client et conservé au renvoi) mémorisé côté serveur par `(userId, room, clientId)` | `scripts/check-v3.js` (`STAGE=3` : deux `message:send` avec le même `clientId` produisent un seul message publié) | **Séance 8** |
| **M10** | **Écrasement silencieux de la note partagée** lors d'éditions concurrentes | Fiabilité | Deux utilisateurs éditant simultanément / `note:update` | **Moyenne** | Contrôle de concurrence optimiste (`baseVersion`) vérifié de façon synchrone ; refus `VERSION_CONFLICT` renvoyant `currentNote` ; conservation du brouillon local côté client | `scripts/check-v3.js` (`STAGE=4` : deux éditions sur la même version provoquent un conflit sans perte de données) | **Séance 8** |
| **M11** | **Fuite du jeton ou des mots de passe** dans les URL, journaux ou stockage navigateur | Identité / Confidentialité | Observateur logs / Script tiers / Accès machine | **Haute** | Jeton transmis uniquement dans `auth` (jamais en query string), jamais journalisé, conservé uniquement en RAM côté client ; mots de passe hachés (`scrypt`), jamais en clair ; `POST /api/login` renvoie une erreur générique `401` sans révéler l'existence d'un compte | Vérification des journaux serveur, code client et réponses HTTP dans `scripts/check-v2.5.js` | **Séance 7** |
| **M12** | **Désynchronisation d'état et contournement de débit entre plusieurs instances** | Saturation / Fiabilité | Architecture multi-instances derrière un répartiteur | **Moyenne** | Adaptateur Redis Socket.IO + état partagé (historiques, notes, compteurs, seaux de débit, `clientId`) dans Redis | Déploiement `docker compose` avec 2 instances + Redis | **Séance 9** |

---

## 2. Mesures déjà couvertes par la v2 (vérifiées dans le code)

- **Contrôle d'appartenance au salon** : `server/src/index.js` vérifie `socket.rooms.has(channel)` sur `message:send`, `room:leave`, `typing:start` et `typing:stop`.
- **Taille maximale des trames** : `maxHttpBufferSize: 16 * 1024` (16 Ko) configuré sur le serveur Socket.IO.
- **Historique mémoire borné** : limité à `50` messages par salon (`MAX_HISTORY`).
- **Échappement XSS à l'affichage** : uniquement des interpolations Vue `{{ }}`, aucun `v-html`.

---

## 3. Menaces laissées hors périmètre (limites assumées du projet)

Conformément au cahier des charges (section 2.7) :
- **Chiffrement du trafic en transit (HTTPS / WSS / TLS)** : non configuré en développement local ; en production, la terminaison TLS doit être assurée par le reverse proxy (avec `wss://`, `HSTS` et redirection HTTPS).
- **Révocation immédiate de jeton JWT / rafraîchissement sans déconnexion** : les jetons ont une durée de vie courte (`15 min`) ; une liste de révocation persistante nécessiterait un stockage externe dédié.
- **Protection DDoS réseau / volumétrique (couche 3/4)** : relève de l'infrastructure (pare-feu, WAF, répartiteur de charge).
- **Stockage durable (base de données sur disque) et haute disponibilité Redis** : les données vivent en mémoire vive (serveur puis Redis en séance 9).

---

## 4. Suivi de mise en œuvre (bilan v2.5 et v3)

### Menaces traitées et vérifiées en Séance 7 (`v2.5`) et Séance 8 (`v3`)
- **M1 & M11 (Identité, JWT, secret, hachage)** : traitées dans `server/src/users.js`, `server/src/auth.js` et `io.use()` ; prouvées par `scripts/check-v2.5.js` (refus sans `JWT_SECRET`, `401` uniforme, rejet de `missing_token`, `invalid_token`, `token_expired`, mauvais secret et `alg: none`, `author` forgé ignoré).
- **M3 (Contrôle d'origine / CSWSH)** : traitée par `allowRequest` + `cors` sur `ALLOWED_ORIGINS` ; prouvée par `scripts/check-v2.5.js` (origine `https://evil.example` refusée en long polling `403` et en WebSocket direct).
- **M2 (Autorisation par salon)** : traitée de façon centralisée dans `server/src/rooms.js` (`canAccessRoom` / `authorizeRoomAccess`, refus par défaut) ; prouvée par `scripts/check-v3.js` (`STAGE=1` : `bob` ne voit pas `staff` et reçoit `FORBIDDEN` sur `room:join` et `message:send`, noms arbitraires rejetés).
- **M4 (Validation par schéma)** : traitée dans `server/src/schemas.js` (schémas Zod sur `POST /api/login` et sur 100 % des événements entrants, sans fuite de détails Zod) ; prouvée par `scripts/check-v3.js` (`STAGE=2`).
- **M5 & M6 (Saturation débit et connexions)** : traitées dans `server/src/rateLimit.js` (token bucket par `user.id` tous onglets confondus, appliqué avant validation et purgé périodiquement ; `MAX_CONNECTIONS_PER_USER`) ; prouvées par `scripts/check-v3.js` (`STAGE=2` : `RATE_LIMITED`, déconnexion après abus prolongé, `too_many_connections`).
- **M7 (XSS)** : couverte côté client par l'échappement natif Vue `{{ }}`, zéro `v-html`/`innerHTML`, et stockage du JWT uniquement en mémoire vive.
- **M8 & M9 (Reprise après coupure et idempotence)** : traitées dans `server/src/index.js` (`afterId`, `serverInstanceId`, `HISTORY_SIZE`, `recentClientIds` par `(userId, room, clientId)`) et `useSocket.js` ; prouvées par `scripts/check-v3.js` (`STAGE=3` avec `HISTORY_SIZE=10`).
- **M10 (Concurrence sur la note partagée)** : traitée par versionnage optimiste synchrone (`baseVersion` / `VERSION_CONFLICT` + conservation du brouillon client) ; prouvée par `scripts/check-v3.js` (`STAGE=4`).

### Menaces restantes (échéance Séance 9)
- **M12 (Multi-instances et état partagé)** : l'ensemble de l'état applicatif (historiques, notes, compteurs, seaux de débit, `clientId`, connexions par utilisateur) réside encore dans la mémoire d'un seul processus Node.js. Traitée en **Séance 9** via Redis et `@socket.io/redis-adapter` (détails dans `docs/notes-v3.md`).

