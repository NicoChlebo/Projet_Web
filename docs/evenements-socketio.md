# Conception des événements et des salons Socket.IO (v2)

> Document de conception produit en **Séance 5** servant de contrat de référence entre le serveur et le client pour l'implémentation de la **v2** (Séance 6).
> Périmètre couvert : connexion identifiée, salons de discussion multiples, envoi/diffusion de messages avec accusé de réception, présence multi-onglets et indicateur « en train d'écrire ».

---

## 1. Tri de la v1 : ce qui change avec Socket.IO

Relecture de `docs/protocole-messages.md` et `docs/notes-v1.md` :

| Élément v1 (`ws`) | Décision en v2 (Socket.IO) | Justification |
| :--- | :--- | :--- |
| **Enveloppe `{ v, type, payload }`** | **Supprimé / Transformé** | Socket.IO porte nativement le nom d'événement (`emit(event, payload)` / `on(event, handler)`) et la sérialisation JSON. Le champ `type` devient le nom de l'événement ; le champ `v` est déplacé dans `auth.protocolVersion` lors du handshake. |
| **`user:identify` et `user:welcome`** | **Supprimé / Transformé** | Remplacé par le middleware de connexion `io.use()` qui lit `socket.handshake.auth.author`, le valide avant l'événement `connection`, et stocke l'identité dans `socket.data.author`. En cas de refus, `next(new Error('invalid_author'))` déclenche `connect_error` côté client. |
| **Événement global `server:error`** | **Transformé** | Les erreurs de validation liées à une requête client sont renvoyées directement dans l'accusé de réception (`{ ok: false, error: { code, message } }`). Un événement dédié n'est réservé qu'aux refus asynchrones décidés par le serveur sans requête associée. |
| **Aiguillage manuel (`if`/`switch`)** | **Supprimé** | Remplacé par les gestionnaires nommés `socket.on(event, ...)`. |
| **Heartbeat `ping`/`pong` manuel** | **Supprimé** | Engine.IO gère nativement le heartbeat (`pingInterval: 25000`, `pingTimeout: 20000`, fermeture sur raison `ping timeout`). |
| **Diffusion manuelle (`for ... wss.clients`)** | **Supprimé** | Remplacé par les salons Socket.IO (`socket.join`, `io.to(room)`, `socket.to(room)`). |
| **Validation métier (auteur, texte, salon)** | **Conservé et enrichi** | Socket.IO ne valide aucune donnée applicative : le serveur contrôle systématiquement chaque charge utile reçue, la taille (`maxHttpBufferSize: 16384`), et l'appartenance au salon. |
| **Contrôle de la version du protocole** | **Transformé** | Porté une seule fois à la connexion dans `socket.handshake.auth.protocolVersion` (défaut `2`) plutôt que répété dans chaque message. |

---

## 2. Conventions

### 2.1. Transport et connexion
- **Point d'entrée** : serveur HTTP + Socket.IO sur le port `3000`, chemin standard `/socket.io`.
- **Proxy de développement Vite** : `/socket.io` redirigé vers `http://localhost:3000` avec `ws: true`.
- **Taille maximale d'un paquet** : `maxHttpBufferSize: 16 * 1024` (16 Ko).
- **Authentification temporaire v2 (identification)** : fournie dans l'option client `auth: { author, protocolVersion: 2 }` et validée côté serveur par `io.use()`.
- **Instance unique côté client** : un seul socket Socket.IO par onglet, avec `autoConnect: false`, géré par le composable `useSocket`.

### 2.2. Nommage des événements
- Format : `domaine:action` en minuscules.
- **Demande du client** (Client $\rightarrow$ Serveur) : verbe à l'infinitif / impératif (`room:join`, `room:leave`, `message:send`, `typing:start`, `typing:stop`).
- **Fait diffusé par le serveur** (Serveur $\rightarrow$ Clients) : fait constaté (`rooms:list`, `message:new`, `presence:update`, `typing:update`).
- Aucun nom réservé Socket.IO (`connect`, `disconnect`, `disconnecting`, `connect_error`, `newListener`, `removeListener`) n'est réutilisé comme événement applicatif.

### 2.3. Forme des charges utiles
- **Un seul objet JSON** par événement, jamais une liste d'arguments positionnels.
- Permet d'ajouter ultérieurement des champs facultatifs (ex. `clientId` pour l'idempotence en séance 7/8, `lastMessageId` pour la reprise, version de note partagée) sans casser les clients existants.
- Les champs inconnus sont ignorés silencieusement.
- Les champs attribués par le serveur (`id`, `author`, `at`) ne doivent jamais être acceptés depuis le client ; s'ils sont fournis, ils sont ignorés et remplacés par les valeurs serveur.

### 2.4. Forme commune des accusés de réception
Chaque événement client nécessitant une confirmation accepte un callback d'accusé (`ack`).
- Côté serveur : vérification systématique `const reply = typeof ack === 'function' ? ack : () => {};` et appel **une seule fois**.
- Côté client : délai maximal systématique via `socket.timeout(5000).emitWithAck(...)`.

**Succès :**
```json
{ "ok": true, "...données spécifiques" }
```

**Échec applicatif :**
```json
{
  "ok": false,
  "error": {
    "code": "CODE_ERREUR",
    "message": "Description compréhensible pour l'utilisateur"
  }
}
```

---

## 3. Architecture des salons

### 3.1. Salon Socket.IO vs Espace de noms (Namespace)
Chaque salon de discussion correspond à un **salon Socket.IO (room)** au sein de l'espace de noms par défaut `/` et **non** à un espace de noms dédié :
- **Création et cycle de vie** : les salons sont gérés dynamiquement côté serveur sans déclaration préalable ni multiplication d'écouteurs.
- **Middleware unique** : le middleware d'identification `io.use()` (et plus tard d'authentification en séance 7) s'applique une seule fois sur `/`.
- **Gestionnaires mutualisés** : les événements `message:send`, `typing:start`, etc. sont enregistrés une seule fois sur chaque socket, quel que soit le nombre de salons rejoints.
- **Évolutivité** : un espace de noms dédié (ex. `/admin` pour les métriques) reste possible sans interférer avec les salons de discussion.

### 3.2. Inventaire des salons
Quatre salons fixes existent au démarrage (`general`, `tech`, `random`, `staff`). Les utilisateurs ne peuvent pas créer ni supprimer de salon. Rejoindre un salon vide renvoie un historique vide `[]` et une liste de présents contenant uniquement l'utilisateur qui vient d'entrer.

| Nom interne Socket.IO | Nom applicatif | Qui y entre | Quand | Ce qui est envoyé à l'entrée |
| :--- | :--- | :--- | :--- | :--- |
| `room:general` | `general` | Tout utilisateur connecté (v2) | Sur demande `room:join` validée par le serveur | Accusé `{ ok: true, room, history, users }` + diffusion `presence:update` au salon |
| `room:tech` | `tech` | Tout utilisateur connecté (v2) | Sur demande `room:join` validée par le serveur | Accusé `{ ok: true, room, history, users }` + diffusion `presence:update` au salon |
| `room:random` | `random` | Tout utilisateur connecté (v2) | Sur demande `room:join` validée par le serveur | Accusé `{ ok: true, room, history, users }` + diffusion `presence:update` au salon |
| `room:staff` | `staff` | Tout utilisateur en v2 (réservé rôle `staff` dès séance 7/8) | Sur demande `room:join` validée par le serveur | Accusé `{ ok: true, room, history, users }` + diffusion `presence:update` au salon |
| `user:<author>` | *(salon technique)* | Toutes les connexions de l'utilisateur `<author>` | Automatiquement côté serveur à `connection` | Rien (sert à cibler tous les onglets d'un même utilisateur si besoin) |

### 3.3. Comportement à la reconnexion
Lorsqu'une connexion est coupée puis rétablie automatiquement par Socket.IO :
- Le serveur crée un nouveau `socket.id`, un nouveau `socket.data` (rempli à nouveau par `io.use()`), et la nouvelle socket n'appartient à aucun salon `room:*`.
- Côté client, le gestionnaire `connect` ré-émet automatiquement `room:join` pour chaque salon ouvert localement (dont le salon actif), ce qui restaure l'abonnement, rafraîchit l'historique et met à jour la présence.

---

## 4. Catalogue des événements

| Événement | Sens | Cible de diffusion | Charge utile | Accusé (`ack`) |
| :--- | :--- | :--- | :--- | :--- |
| `rooms:list` | S $\rightarrow$ C | Émetteur (`socket.emit`) | `{ rooms: string[] }` | Non |
| `room:join` | C $\rightarrow$ S | — (traité par le serveur) | `{ room: string }` | Oui : `{ ok: true, room, history, users }` ou `{ ok: false, error }` |
| `room:leave` | C $\rightarrow$ S | — (traité par le serveur) | `{ room: string }` | Oui : `{ ok: true, room }` ou `{ ok: false, error }` |
| `message:send` | C $\rightarrow$ S | — (traité par le serveur) | `{ room: string, text: string }` | Oui : `{ ok: true, message }` ou `{ ok: false, error }` |
| `message:new` | S $\rightarrow$ C | Salon avec émetteur (`io.to('room:' + room)`) | `{ id: number, room: string, author: string, text: string, at: string }` | Non |
| `presence:update` | S $\rightarrow$ C | Salon avec émetteur (`io.to('room:' + room)`) | `{ room: string, users: string[] }` | Non |
| `typing:start` | C $\rightarrow$ S | — (volatile, sans ack) | `{ room: string }` | Non |
| `typing:stop` | C $\rightarrow$ S | — (volatile, sans ack) | `{ room: string }` | Non |
| `typing:update` | S $\rightarrow$ C | Salon sans émetteur (`socket.to('room:' + room)`, volatile) | `{ room: string, users: string[] }` | Non |

### Contraintes de validation des charges utiles client
- **`auth.author`** (handshake) : chaîne obligatoire, `trim()`, 1 à 30 caractères correspondant à `^[a-zA-Z0-9_-]{1,30}$`.
- **`room`** (tous les événements) : chaîne obligatoire faisant partie de la liste fermée `['general', 'tech', 'random', 'staff']`.
- **`text`** (`message:send`) : chaîne obligatoire, après `trim()` longueur comprise entre `1` et `2000` caractères.
- **Appartenance** (`message:send`, `room:leave`, `typing:start`, `typing:stop`) : le serveur vérifie `socket.rooms.has('room:' + room)`.
- **Historique** : conservé en mémoire par salon, borné aux **50 derniers messages** les plus récents.
- **Identifiant `id` et horodatage `at`** : générés exclusivement côté serveur (`id` entier croissant unique, `at` chaîne ISO 8601 UTC).

---

## 5. Accusés de réception et gestion des erreurs

### 5.1. Codes d'erreur

| Code | Contexte | Traitement côté interface |
| :--- | :--- | :--- |
| `invalid_author` *(connect_error)* | Handshake refusé par `io.use()` | Affiche un message clair sur le formulaire de connexion et n'ouvre pas de session. |
| `INVALID_PAYLOAD` | Charge utile absente ou mauvais type de champ | Affiche l'erreur dans la bannière d'erreur et conserve le texte saisi. |
| `INVALID_ROOM` | Nom de salon inconnu (hors des 4 salons fixes) | Affiche l'erreur et empêche la bascule vers un salon inexistant. |
| `NOT_IN_ROOM` | Envoi ou sortie d'un salon que la socket n'a pas rejoint | Affiche l'erreur, conserve le texte saisi et invite à rejoindre le salon. |
| `EMPTY_MESSAGE` | Texte vide ou uniquement composé d'espaces | Affiche l'erreur et conserve le focus sur le champ. |
| `MESSAGE_TOO_LONG` | Texte dépassant 2 000 caractères | Affiche l'erreur et conserve le texte saisi pour que l'utilisateur puisse le raccourcir. |
| `OFFLINE` *(local client)* | Tentative d'envoi alors que `socket.connected === false` | Refuse immédiatement sans mettre en tampon, affiche l'erreur et conserve le texte. |
| `ACK_TIMEOUT` *(local client)* | Aucun accusé reçu sous **5 000 ms** | Indique à l'utilisateur que le serveur n'a pas répondu à temps et conserve le texte saisi (en avertissant qu'un nouvel essai peut créer un doublon tant que l'idempotence n'est pas en place). |

### 5.2. Garanties et limites de l'accusé
- **Ce que garantit l'accusé `{ ok: true, message }`** : le serveur a reçu la demande, l'a validée, lui a attribué un `id` et une date `at`, l'a enregistrée dans l'historique mémoire du salon et a déclenché sa diffusion. L'interface peut vider le champ de saisie et marquer le message comme envoyé.
- **Ce que l'accusé ne garantit pas** : que les autres clients connectés ont effectivement reçu et affiché la trame, que le message survivra à un redémarrage du serveur, ni l'absence de doublon en cas de nouvel essai après un `ACK_TIMEOUT` (l'idempotence par `clientId` est prévue en séance 7/8).

---

## 6. Présence et saisie en cours

### 6.1. Présence dédoublonnée multi-onglets
- La liste des présents d'un salon est une **liste d'utilisateurs uniques** (`string[]`), pas une liste de `socket.id`.
- Pour calculer les présents d'un salon `room:<id>`, le serveur inspecte les sockets présentes dans ce salon (via `io.in('room:' + room).fetchSockets()` ou le suivi des sockets du salon) et dédoublonne les valeurs de `socket.data.author`.
- **Départ réel** : si un utilisateur a deux onglets ouverts dans `general` et en ferme un, il reste au moins une socket portant son `author` dans `room:general` ; il reste donc présent. Il ne disparaît qu'à la fermeture de sa dernière connexion dans ce salon.
- **Arrivée** : le client reçoit la liste courante dans l'accusé de `room:join` ; les autres membres reçoivent `presence:update`.
- **Départ brutal** : le serveur écoute l'événement `disconnecting` (déclenché **avant** que Socket.IO ne retire la socket de `socket.rooms`), relève les salons `room:*` quittés, exclut la socket en cours de fermeture du calcul de présence et diffuse `presence:update` dans chaque salon concerné.
- **Coût de la liste complète** : diffuser la liste complète `{ room, users }` est simple, idempotent et évite toute dérive d'état ; au-delà de quelques centaines d'utilisateurs simultanés dans un même salon, il deviendrait nécessaire de passer à des événements différentiels (`presence:joined` / `presence:left`).

### 6.2. Indicateur « en train d'écrire »
- **Émission volatile** : `socket.volatile.emit('typing:start', { room })` côté client et `socket.to('room:' + room).volatile.emit('typing:update', { room, users })` côté serveur afin que les signaux perdus pendant une micro-coupure ne s'accumulent pas en file d'attente.
- **Limitation côté client (throttle + debounce)** :
  - Au plus **1 événement `typing:start` toutes les 2 000 ms** pendant une frappe continue.
  - Un minuteur d'inactivité de **2 500 ms** après la dernière frappe déclenche automatiquement `typing:stop`.
  - L'envoi d'un message ou le changement de salon déclenche immédiatement `typing:stop`.
- **Expiration côté serveur** : le serveur maintient un délai d'expiration de **3 500 ms** par `(room, socket.id)` et nettoie également l'état de saisie sur `room:leave` et `disconnecting`, garantissant la disparition automatique de l'indicateur si le navigateur d'un utilisateur est fermé en pleine frappe.
- **Cible** : diffusé au salon **sans l'émetteur** (`socket.to('room:' + room)`), et filtré sur `u !== currentUser` côté client en cas de multi-onglets.

---

## 7. Vérification par scénarios

### Scénario 1 : Alice se connecte, rejoint un salon où Bob est présent, envoie un message et reçoit l'accusé
1. **Bob** est déjà connecté (`auth: { author: 'bob' }`) et membre de `room:general`.
2. **Alice** ouvre la connexion `io({ auth: { author: 'alice', protocolVersion: 2 } })`.
3. Le middleware serveur `io.use()` valide `'alice'`, pose `socket.data.author = 'alice'` et appelle `next()`.
4. Le serveur déclenche `connection`, ajoute la socket d'Alice à `user:alice` et émet `rooms:list` (`{ rooms: ['general', 'tech', 'random', 'staff'] }`) à Alice.
5. **Alice** émet `room:join` avec `{ room: 'general' }` et un callback d'accusé (timeout 5 s).
6. Le serveur valide `'general'`, appelle `socket.join('room:general')`, répond dans l'accusé d'Alice : `{ ok: true, room: 'general', history: [...], users: ['alice', 'bob'] }`.
7. Le serveur diffuse `presence:update` (`{ room: 'general', users: ['alice', 'bob'] }`) à `io.to('room:general')` : **Alice** et **Bob** mettent à jour leur liste de présents.
8. **Alice** émet `message:send` (`{ room: 'general', text: 'Bonjour Bob !' }`) avec accusé (timeout 5 s).
9. Le serveur vérifie l'appartenance à `room:general` et la longueur du texte, crée `{ id: 1, room: 'general', author: 'alice', text: 'Bonjour Bob !', at: '...' }`, le stocke dans l'historique du salon, répond dans l'accusé d'Alice `{ ok: true, message }`, puis diffuse `message:new` à `io.to('room:general')`.
10. **Alice** vide son champ de saisie à réception de l'accusé et affiche le message (dédoublonné par `id`) ; **Bob** reçoit `message:new` et affiche le message (annoncé par son lecteur d'écran).

### Scénario 2 : Bob perd sa connexion sans fermeture propre
1. **Bob** (seul onglet ouvert dans `general`, en train de taper) subit une coupure réseau brutale.
2. Côté **Bob**, Socket.IO détecte la perte de transport (ou expiration du ping) : l'événement `disconnect` est déclenché, l'interface de Bob affiche « Déconnecté — reconnexion en cours… » (annoncé au lecteur d'écran) et désactive l'envoi.
3. Côté **serveur**, après `pingInterval + pingTimeout` (ou fermeture TCP détectée), l'événement `disconnecting` se déclenche sur la socket de Bob alors que `socket.rooms` contient encore `'room:general'`.
4. Le serveur retire la saisie active de Bob dans `general`, diffuse `typing:update` (`{ room: 'general', users: [] }`) à `socket.to('room:general')`.
5. Le serveur recalcule les présents de `room:general` en excluant la socket de Bob ; aucune autre socket de Bob n'étant présente, il diffuse `presence:update` (`{ room: 'general', users: ['alice'] }`) à `room:general`.
6. **Alice** voit disparaître l'indicateur « bob écrit… » puis voit `bob` disparaître de la liste des présents.
7. Lorsque le réseau revient, le client de **Bob** se reconnecte automatiquement (`connect`), ré-émet `room:join` pour `general`, récupère l'historique et la présence courante, et **Alice** revoit `bob` dans les présents.

### Scénario 3 : Charge utile invalide puis message dans un salon non rejoint
1. **Alice** (connectée et membre uniquement de `general`) émet `message:send` avec `{ room: 'general', text: '   ' }` et un accusé.
2. Le serveur vérifie `room` (valide, membre) puis `text.trim()` (longueur 0) et appelle `ack({ ok: false, error: { code: 'EMPTY_MESSAGE', message: 'Le message ne peut pas être vide.' } })`. Aucun `message:new` n'est diffusé. L'interface d'Alice affiche l'erreur et conserve la saisie.
3. **Alice** émet ensuite `message:send` avec `{ room: 'tech', text: 'Test non membre' }` et un accusé.
4. Le serveur vérifie `socket.rooms.has('room:tech')` (faux) et appelle `ack({ ok: false, error: { code: 'NOT_IN_ROOM', message: 'Vous devez rejoindre le salon avant d\'y envoyer un message.' } })`. Aucun message n'est diffusé dans `tech`. L'interface d'Alice affiche l'erreur et conserve son texte.

---

## 8. Décisions laissées ouvertes et pistes d'évolution

### Décisions différées (séances 7 à 9)
- **Authentification réelle et rôles (séance 7)** : en v2, le nom `author` est déclaratif et le salon `staff` n'est pas encore restreint. La séance 7 remplacera l'identification déclarative par une vérification d'identifiants/jeton dans `io.use()` et contrôlera le rôle `staff` dans `room:join` et `message:send`.
- **Note partagée (séance 8)** : l'enveloppe par événements nommés permettra d'ajouter `note:update`, `note:updated` et `note:conflict` sans modifier les événements existants, et d'ajouter un champ facultatif `note` dans l'accusé de `room:join`.
- **Reprise après coupure et idempotence (séance 8)** : l'ajout des champs facultatifs `sinceId` dans `room:join` et `clientId` dans `message:send` s'intègre sans rupture dans les objets existants. L'option Socket.IO `connectionStateRecovery` offre un rattrapage partiel en mémoire sur une coupure courte, mais reste insuffisante car elle ne survit pas à un redémarrage serveur et n'est pas compatible avec l'adaptateur Redis Pub/Sub de base.
- **Multi-instances et Redis (séance 9)** : l'historique mémoire des salons, le compteur d'IDs, l'état de saisie et les rooms locales reposent aujourd'hui sur la mémoire d'un seul processus Node.js. Avec plusieurs instances, il faudra l'adaptateur Redis (`@socket.io/redis-adapter`) pour la diffusion/présence inter-instances et un stockage Redis partagé pour l'historique et les identifiants.
- **Espace de noms dédié `/admin`** : pourrait être ajouté ultérieurement avec son propre middleware de rôle `staff` pour diffuser les métriques temps réel (connexions actives, messages/sec) sans polluer l'espace `/`.

---

## 9. Retour d'implémentation (v2) et ajustements

Lors de l'implémentation de la v2 (Séance 6), le contrat défini ci-dessus a été respecté intégralement avec trois précisions mineures ajoutées dans le code :
- **Protection contre les exceptions dans les gestionnaires serveur** : chaque gestionnaire (`room:join`, `room:leave`, `message:send`) est entouré d'un bloc `try/catch` renvoyant `{ ok: false, error: { code: 'INTERNAL_ERROR', message: '...' } }` afin qu'aucune exception inattendue n'arrête le processus Node.js.
- **Expiration de la saisie côté serveur** : lorsque le minuteur serveur de `3 500 ms` expire sans nouveau `typing:start`, la mise à jour `typing:update` est diffusée à `io.to('room:' + room)` (en mode `volatile`) pour garantir le nettoyage chez tous les membres restants.
- **Annonces d'accessibilité (`aria-live`)** : le client expose deux régions persistantes dès le montage initial (`aria-live="polite"` pour l'état de connexion, les messages entrants d'autres utilisateurs et les arrivées/départs du salon actif ; `aria-live="assertive"` pour les erreurs). L'indicateur de saisie porte `aria-hidden="true"` afin de ne jamais saturer le lecteur d'écran.

---

## 10. Authentification HTTP et jeton JWT (v2.5)

### 10.1. Route `POST /api/login`
- **Comptes de démonstration** (mots de passe hachés en `scrypt` avec sel dans `server/src/users.js`) : `alice` (rôle `staff`), `bob`, `carol`.
- **Requête** : `Content-Type: application/json`, corps `{ "username": "alice", "password": "..." }`.
- **Réponses** :
  - `200 OK` : `{ "token": "<jwt>", "user": { "id": "u-alice", "name": "alice", "roles": ["staff"] }, "expiresIn": "15m" }`
  - `400 Bad Request` : `{ "error": { "code": "invalid_json" | "invalid_payload", "message": "..." } }` (JSON malformé ou champs manquants / non-chaînes)
  - `401 Unauthorized` : `{ "error": { "code": "invalid_credentials", "message": "Identifiants invalides." } }` (réponse volontairement identique pour nom inconnu ou mot de passe faux afin d'éviter l'énumération des comptes)

### 10.2. Format du jeton et secret
- **Algorithme imposé côté serveur** : `HS256` (`algorithms: ['HS256']`, rejet de `alg: none`).
- **Revendications incluses** : `sub` (identifiant utilisateur), `name` (nom d'affichage), `roles` (tableau des rôles), `iat` et `exp` (durée de vie par défaut `15m`, configurable par `JWT_EXPIRES_IN`). Aucun mot de passe ni secret n'est placé dans le jeton.
- **Secret de signature** : fourni obligatoirement par la variable d'environnement `JWT_SECRET` ($\ge 32$ caractères). En son absence, le serveur refuse de démarrer.
- **Handshake Socket.IO** : le client transmet `{ token }` via une fonction `auth: (cb) => cb({ token: currentToken() })`. Codes d'erreur `connect_error` renvoyés par `io.use()` : `missing_token`, `token_expired`, `invalid_token`.
- **Contrôle d'origine** : liste blanche `ALLOWED_ORIGINS` (défaut `http://localhost:5173,http://127.0.0.1:5173`) vérifiée via `allowRequest` (couvre WebSocket et long polling) et `cors`.

---

## 11. Évolutions de la version v3 (Séance 8)

### 11.1. Autorisation, validation et débit
- **Filtrage `rooms:list`** : le serveur envoie `{ rooms: string[], serverInstanceId: string }` contenant uniquement les salons autorisés pour les rôles du jeton (`staff` masqué pour les comptes sans rôle `staff`).
- **Ordre de traitement** dans chaque gestionnaire : **1. Limitation de débit** (par `user.id`, tous onglets confondus) $\rightarrow$ **2. Validation Zod** (utilisation exclusive de `parsed.data`, zéro détail interne exposé) $\rightarrow$ **3. Autorisation et appartenance au salon** (`authorizeRoomAccess` + `socket.rooms.has`).
- **Nouveaux codes d'erreur** :
  - `FORBIDDEN` : accès interdit à un salon réservé (`staff` sans rôle).
  - `RATE_LIMITED` : débit dépassé ; après `RATE_LIMIT_MAX_VIOLATIONS` violations (défaut `10`), le serveur force `socket.disconnect(true)`.
  - `too_many_connections` *(connect_error)* : nombre maximal de connexions simultanées par utilisateur atteint (`MAX_CONNECTIONS_PER_USER`, défaut `5`).

### 11.2. Reprise après coupure et idempotence
- **`room:join`** accepte les champs facultatifs `{ room, afterId?, serverInstanceId? }` et retourne :
  ```json
  {
    "ok": true,
    "room": "general",
    "serverInstanceId": "<uuid>",
    "history": [],
    "resynced": false,
    "truncated": false,
    "users": ["alice"],
    "note": { "room": "general", "version": 0, "text": "", "updatedBy": null, "updatedAt": null }
  }
  ```
  - Si `afterId` est fourni et qu'aucun message n'a été évincé (et même `serverInstanceId`), `history` ne contient que les messages d'identifiant `> afterId` (`resynced: false`).
  - Si des messages ont été évincés (trou > `HISTORY_SIZE`) ou si le serveur a redémarré (`serverInstanceId` différent ou `afterId > lastId`), le serveur renvoie l'historique courant avec `resynced: true, truncated: true`.
- **`message:send`** accepte `{ room, text, clientId? }` : si le même `(userId, room, clientId)` est renvoyé, le serveur retourne `{ ok: true, message, deduplicated: true }` sans republier ni rediffuser `message:new`.

### 11.3. Note partagée par salon
| Événement | Sens | Cible | Charge utile | Accusé (`ack`) |
| :--- | :--- | :--- | :--- | :--- |
| `note:update` | C $\rightarrow$ S | — (traité par le serveur) | `{ room: string, baseVersion: number, text: string }` | `{ ok: true, note }` ou `{ ok: false, error: { code: 'VERSION_CONFLICT', message }, currentNote }` |
| `note:updated` | S $\rightarrow$ C | Salon (`io.to('room:' + room)`) | `{ room, version, text, updatedBy, updatedAt }` | Non |



