# Salon Temps Réel — Version v2 (Socket.IO)

Application de discussion et de travail collaboratif en temps réel développée dans le cadre du module **Web Temps Réel**.

## Démarrage rapide

### Prérequis
- Node.js (version 18+ LTS recommandée)
- npm

### 1. Démarrer le serveur (Port 3000)
```bash
cd server
npm install
npm run dev
```
Le serveur Express + Socket.IO démarre sur `http://localhost:3000` (endpoint `/socket.io`).

### 2. Démarrer le client Vue / Vite (Port 5173)
```bash
cd client
npm install
npm run dev
```
L'application client est accessible sur `http://localhost:5173`. Le proxy de développement Vite redirige `/socket.io` vers `http://localhost:3000` avec `ws: true`.

### 3. Lancer la vérification automatisée (serveur démarré)
```bash
STAGE=3 node scripts/check-v2.js
```
Ou sous PowerShell :
```powershell
$env:STAGE="3"; node scripts/check-v2.js
```

---

## Fonctionnalités de la v2 (Séances 5 & 6)

- **Connexion Socket.IO identifiée** : validation du nom d'utilisateur au handshake via le middleware `io.use()` (`socket.handshake.auth.author`), stocké dans `socket.data.author` sans message d'introduction séparé. Une seule connexion Socket.IO par onglet via le composable `useSocket`.
- **Salons de discussion multiples** : quatre salons fixes (`general`, `tech`, `random`, `staff`) que l'utilisateur peut rejoindre (`room:join`) et quitter (`room:leave`), avec réception de l'historique (50 derniers messages) et de la liste des présents à l'entrée.
- **Accusés de réception** : chaque envoi (`message:send`) retourne `{ ok: true, message }` ou `{ ok: false, error }` avec délai maximal de 5 s côté client ; en cas de refus, de coupure ou d'absence de réponse, l'erreur s'affiche et le texte saisi est conservé.
- **Reconnexion automatique** : après redémarrage du serveur ou coupure réseau, le client se reconnecte automatiquement et rejoint de nouveau ses salons ouverts.
- **Présence dédoublonnée multi-onglets** : un utilisateur connecté dans plusieurs onglets n'apparaît qu'une seule fois dans les présents et ne disparaît qu'à la fermeture de son dernier onglet (géré via `disconnecting`).
- **Indicateur « en train d'écrire »** : émis en mode `volatile`, limité à au plus un événement toutes les 2 secondes, effacé automatiquement à l'arrêt de frappe, à l'envoi ou à la déconnexion, et diffusé uniquement aux autres membres du salon.
- **Accessibilité (`aria-live`)** : deux régions persistantes dès le chargement annoncent l'état de connexion, les nouveaux messages des autres utilisateurs, les arrivées/départs et les erreurs, sans jamais annoncer la saisie en cours ni les propres messages de l'utilisateur.

---

## Documentation du projet

- Conception des événements et salons Socket.IO : [`docs/evenements-socketio.md`](docs/evenements-socketio.md)
- Choix technologiques et bilans v0 / v1 / v2 : [`docs/choix-technologiques.md`](docs/choix-technologiques.md)
- Notes de sécurité v2 (préparation séance 7) : [`docs/notes-v2.md`](docs/notes-v2.md)
- Spécification historique WebSocket v1 : [`docs/protocole-messages.md`](docs/protocole-messages.md)
- Notes d'implémentation v1 : [`docs/notes-v1.md`](docs/notes-v1.md)
