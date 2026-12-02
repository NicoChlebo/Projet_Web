# Notes de sécurité v2 — Préparation de la Séance 7 (Analyse des menaces)

> Inventaire des vulnérabilités et abus possibles par un utilisateur malveillant sur la version **v2** (Socket.IO sans authentification réelle ni contrôle de débit).
> Ce document sert de point de départ à l'analyse des menaces et au durcissement de la **Séance 7**.

---

## Inventaire des surfaces d'attaque de la v2

| # | Ce qu'un attaquant peut faire | Comment (requête / événement / donnée) | Impact pour les autres utilisateurs et le serveur |
| :--- | :--- | :--- | :--- |
| **1** | **Usurper l'identité d'un autre utilisateur** | Se connecter avec `io({ auth: { author: 'alice' } })` sans aucun mot de passe ni jeton. Le middleware `io.use()` accepte n'importe quel nom syntaxiquement valide. | Peut envoyer des messages signés `alice`, manipuler la présence d'`alice` dans les salons et tromper tous les participants. |
| **2** | **Accéder au salon réservé `staff`** | Émettre `room:join` avec `{ room: 'staff' }` puis `message:send` avec `{ room: 'staff', text: '...' }`. En v2, la liste des salons autorisés ne vérifie aucun rôle utilisateur. | Lecture de l'historique confidentiel du salon `staff`, visibilité des présents et injection de messages dans un canal restreint. |
| **3** | **Inonder un salon de messages (spam / DoS applicatif)** | Envoyer en boucle rapide `message:send` (ex. 1 000 messages/seconde depuis un script Node.js) sur un ou plusieurs onglets. Aucune limitation de débit (*rate limiting*) n'existe. | Saturation de l'Event Loop Node.js, dégradation de la latence pour tous les clients, écrasement instantané de l'historique glissant (50 messages) et gel de l'interface navigateur des victimes. |
| **4** | **Saturer le serveur par ouverture massive de connexions (DoS)** | Ouvrir 1 000+ connexions simultanées `io(url, { auth: { author: 'bot' } })` depuis un script. Aucune limite de connexions par IP ou par utilisateur n'est appliquée. | Épuisement de la mémoire RAM, des descripteurs de fichiers (file descriptors) et du CPU lors des broadcasts dans un salon. |
| **5** | **Exploiter une connexion depuis un site tiers (CSWSH / absence de contrôle d'origine)** | Une page web malveillante hébergée sur un autre domaine ouvre une connexion WebSocket vers `ws://localhost:3000/socket.io/...`. Le serveur n'impose pas de liste blanche sur l'en-tête `Origin` lors du handshake. | Dès que des cookies de session seront ajoutés (séance 7), un site tiers pourrait agir au nom de la victime connectée (Cross-Site WebSocket Hijacking). |
| **6** | **Tenter une injection HTML / XSS via le texte des messages** | Émettre `message:send` avec `{ room: 'general', text: '<img src=x onerror=alert(1)>' }`. Aujourd'hui Vue échappe par défaut l'interpolation `{{ msg.text }}`, donc le code ne s'exécute pas dans l'interface actuelle, mais le texte brut est accepté et diffusé tel quel. | Risque élevé si un futur composant utilise `v-html` (ex. rendu enrichi ou note partagée) ou si un autre client affiche le message sans échappement. |
| **7** | **Spammer les événements volatils de saisie ou de changement de salon** | Émettre en boucle `typing:start` / `typing:stop` ou `room:join` / `room:leave` sans respecter le délai client de 2 s (le throttle est uniquement côté client). | Surcharge inutile du serveur (création/annulation permanente de timers, recalcul et broadcast de `presence:update` / `typing:update` à tout le salon). |
| **8** | **Provoquer des doublons de messages ou saturer la mémoire** | Ré-émettre plusieurs fois `message:send` avec le même contenu (aucun `clientId` d'idempotence), ou envoyer des messages de taille maximale (2 000 caractères) en continu dans tous les salons. | Pollution des conversations par doublons et consommation mémoire inutile ; en outre, tout redémarrage efface l'historique stocké uniquement en RAM du processus. |

---

## Synthèse des mesures à introduire en Séance 7 et 8

1. **Authentification serveur** (comptes `alice`, `bob`, `carol`, rôle `staff`) et session signée / jeton contrôlé dans `io.use()` afin que le client ne choisisse jamais son identité ni ses droits.
2. **Contrôle strict de l'en-tête `Origin`** lors du handshake HTTP/Socket.IO.
3. **Autorisation par salon** vérifiée côté serveur sur `room:join` et `message:send` (accès au salon `staff` réservé au rôle `staff`).
4. **Limitation de débit globale par utilisateur** (tous onglets confondus) avec refus puis déconnexion en cas d'abus prolongé.
5. **Validation par schéma strict** et **idempotence** par identifiant client (`clientId`).
