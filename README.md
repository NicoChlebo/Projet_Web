# Salon Temps Réel — Version v3 (Sécurisation, Reprise et Note partagée)

Application de discussion et de travail collaboratif en temps réel développée dans le cadre du module **Web Temps Réel**.

## Démarrage rapide

### Prérequis
- Node.js (version 18+ LTS recommandée)
- npm

### 1. Démarrer le serveur (Port 3000)
Le serveur exige la variable d'environnement `JWT_SECRET` (au moins 32 caractères) :

```bash
cd server
npm install
JWT_SECRET="dev-super-secret-key-at-least-32-chars-long" npm run dev
```

Sous PowerShell :
```powershell
cd server
$env:JWT_SECRET = "dev-super-secret-key-at-least-32-chars-long"
npm run dev
```

Comptes de démonstration disponibles (mots de passe hachés en `scrypt`) :
- `alice` / `alice123` (rôle `staff` — accès aux 4 salons dont `staff`)
- `bob` / `bob123` (utilisateur standard — salons `general`, `tech`, `random`)
- `carol` / `carol123` (utilisateur standard — salons `general`, `tech`, `random`)

### 2. Démarrer le client Vue / Vite (Port 5173)
```bash
cd client
npm install
npm run dev
```
L'application client est accessible sur `http://localhost:5173` (proxy Vite vers `/api` et `/socket.io` avec `ws: true`).

### 3. Lancer les scripts de vérification automatisés (serveur démarré)
Vérification `v2.5` (authentification JWT et contrôle d'origine) :
```powershell
$env:JWT_SECRET = "dev-super-secret-key-at-least-32-chars-long"
node scripts/check-v2.5.js
```

Vérification complète `v3` (avec `HISTORY_SIZE=10` côté serveur et client de test) :
```powershell
$env:JWT_SECRET = "dev-super-secret-key-at-least-32-chars-long"
$env:HISTORY_SIZE = "10"
$env:STAGE = "4"
node scripts/check-v3.js
```

---

## Fonctionnalités de la v3 (Séances 7 & 8)

- **Authentification JWT & Origine (`v2.5`)** : route `POST /api/login` avec mots de passe hachés `scrypt`, jeton `HS256` vérifié dans `io.use()`, refus de démarrage sans `JWT_SECRET`, contrôle d'origine en liste blanche (`allowRequest` + `cors`), jeton conservé en mémoire côté client et passé par fonction `auth: (cb) => ...`.
- **Autorisation par salon** : décision centralisée dans `server/src/rooms.js` (refus par défaut) ; un utilisateur sans rôle `staff` ne voit ni ne peut rejoindre le salon `staff`.
- **Validation stricte & Limitation de débit** : schémas **Zod** sur chaque événement entrant sans fuite de détail interne, *token bucket* par utilisateur (tous onglets confondus) appliqué avant validation et purgé périodiquement, limite de connexions simultanées par utilisateur.
- **Reprise après coupure & Idempotence** : rattrapage ordonné des messages manqués via `afterId` et `serverInstanceId` dans `room:join`, détection de trou (`HISTORY_SIZE`) et de redémarrage serveur, dédoublonnage des renvois grâce à `clientId`.
- **Note partagée par salon** : édition collaborative avec contrôle de concurrence optimiste (`baseVersion`), détection des conflits (`VERSION_CONFLICT`) sans écraser le brouillon local, choix entre reprendre la version du serveur ou appliquer son texte par-dessus.
- **Accessibilité (`aria-live`)** : annonces polies pour l'état de connexion, les messages entrants d'autres utilisateurs, les arrivées/départs, les messages récupérés et les mises à jour de note ; annonces assertives pour les erreurs ; aucune annonce à chaque frappe.

---

## Documentation du projet

- Analyse des menaces et suivi de sécurité : [`docs/menaces.md`](docs/menaces.md)
- Conception et contrat Socket.IO (v2 / v2.5 / v3) : [`docs/evenements-socketio.md`](docs/evenements-socketio.md)
- Préparation Séance 9 (état mémoire & multi-instances) : [`docs/notes-v3.md`](docs/notes-v3.md)
- Choix technologiques : [`docs/choix-technologiques.md`](docs/choix-technologiques.md)
- Notes de sécurité v2 : [`docs/notes-v2.md`](docs/notes-v2.md)
