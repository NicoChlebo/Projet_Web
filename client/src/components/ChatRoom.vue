<script setup>
import { ref, computed, watch, nextTick } from 'vue';
import { useSocket } from '../composables/useSocket';

const {
  status,
  disconnectReason,
  error,
  infoMessage,
  isAuthenticated,
  currentUser,
  availableRooms,
  joinedRooms,
  activeRoom,
  messagesByRoom,
  presenceByRoom,
  typingByRoom,
  outboxByRoom,
  notesByRoom,
  noteDraftByRoom,
  noteDirtyByRoom,
  noteConflictByRoom,
  lastRemoteMessage,
  lastPresenceEvent,
  lastSyncNotice,
  lastRemoteNoteUpdate,
  login,
  logout,
  joinRoom,
  leaveRoom,
  sendMessage,
  dismissFailedMessage,
  saveNote,
  editNoteDraft,
  acceptServerNote,
  applyDraftOverServerNote,
  notifyTyping,
  stopTyping,
} = useSocket();

const username = ref('alice');
const password = ref('');
const isLoggingIn = ref(false);
const messageText = ref('');
const isSending = ref(false);
const politeAnnouncement = ref('');
const assertiveAnnouncement = ref('');

function announcePolite(text) {
  politeAnnouncement.value = '';
  nextTick(() => {
    politeAnnouncement.value = text;
  });
}

function announceAssertive(text) {
  assertiveAnnouncement.value = '';
  nextTick(() => {
    assertiveAnnouncement.value = text;
  });
}

watch(status, (newStatus, oldStatus) => {
  if (newStatus === oldStatus) {
    return;
  }
  if (newStatus === 'connected') {
    announcePolite(`Connecté au serveur en tant que ${currentUser.value}.`);
  } else if (newStatus === 'reconnecting') {
    announcePolite('Connexion perdue, tentative de reconnexion en cours.');
  } else if (newStatus === 'disconnected' && oldStatus !== 'disconnected') {
    announcePolite('Déconnecté du serveur.');
  }
});

watch(lastRemoteMessage, (msg) => {
  if (!msg) {
    return;
  }
  announcePolite(`Nouveau message de ${msg.author} dans ${msg.room} : ${msg.text}`);
});

watch(lastPresenceEvent, (event) => {
  if (!event) {
    return;
  }
  if (event.type === 'join') {
    announcePolite(`${event.user} a rejoint le salon ${event.room}.`);
  } else if (event.type === 'leave') {
    announcePolite(`${event.user} a quitté le salon ${event.room}.`);
  }
});

watch(lastSyncNotice, (notice) => {
  if (notice?.text) {
    announcePolite(notice.text);
  }
});

watch(lastRemoteNoteUpdate, (note) => {
  if (!note) {
    return;
  }
  announcePolite(
    `Note partagée du salon ${note.room} mise à jour par ${note.updatedBy} (version ${note.version}).`
  );
});

watch(error, (errMsg) => {
  if (errMsg) {
    announceAssertive(errMsg);
  }
});

const isConnected = computed(() => status.value === 'connected');
const activeMessages = computed(() =>
  activeRoom.value ? messagesByRoom[activeRoom.value] || [] : []
);
const activeOutbox = computed(() =>
  activeRoom.value ? outboxByRoom[activeRoom.value] || [] : []
);
const activeNote = computed(() =>
  activeRoom.value
    ? notesByRoom[activeRoom.value] || {
        room: activeRoom.value,
        version: 0,
        text: '',
        updatedBy: null,
        updatedAt: null,
      }
    : null
);
const activeNoteDraft = computed(() =>
  activeRoom.value ? noteDraftByRoom[activeRoom.value] ?? '' : ''
);
const activeNoteDirty = computed(() =>
  activeRoom.value ? Boolean(noteDirtyByRoom[activeRoom.value]) : false
);
const activeNoteConflict = computed(() =>
  activeRoom.value ? noteConflictByRoom[activeRoom.value] || null : null
);
const activePresence = computed(() =>
  activeRoom.value ? presenceByRoom[activeRoom.value] || [] : []
);
const activeTypingUsers = computed(() =>
  activeRoom.value ? typingByRoom[activeRoom.value] || [] : []
);

const typingLabel = computed(() => {
  const users = activeTypingUsers.value;
  if (users.length === 0) {
    return '';
  }
  if (users.length === 1) {
    return `${users[0]} écrit…`;
  }
  return `${users.join(', ')} écrivent…`;
});

const statusLabel = computed(() => {
  if (status.value === 'connected') {
    return `Connecté en tant que ${currentUser.value}`;
  }
  if (status.value === 'connecting') {
    return 'Connexion en cours...';
  }
  if (status.value === 'reconnecting') {
    return 'Reconnexion en cours...';
  }
  if (status.value === 'error') {
    return 'Connexion refusée';
  }
  if (disconnectReason.value) {
    return `Déconnecté (${disconnectReason.value})`;
  }
  return 'Déconnecté';
});

const statusClass = computed(() => {
  if (status.value === 'connected') return 'status-connected';
  if (status.value === 'connecting' || status.value === 'reconnecting') return 'status-connecting';
  return 'status-disconnected';
});

async function handleLogin() {
  if (isLoggingIn.value) {
    return;
  }
  isLoggingIn.value = true;
  const res = await login(username.value, password.value);
  if (res.ok) {
    password.value = '';
  }
  isLoggingIn.value = false;
}

function handleLogout() {
  logout();
  messageText.value = '';
}

async function handleSelectRoom(room) {
  if (!isConnected.value) {
    return;
  }
  stopTyping();
  if (joinedRooms.value.includes(room)) {
    activeRoom.value = room;
  } else {
    await joinRoom(room, true);
  }
}

async function handleLeaveRoom(room) {
  await leaveRoom(room);
}

function handleMessageInput() {
  if (!activeRoom.value || !isConnected.value) {
    return;
  }
  if (messageText.value.trim().length > 0) {
    notifyTyping(activeRoom.value);
  } else {
    stopTyping();
  }
}

async function handleSendMessage() {
  if (isSending.value || !activeRoom.value) {
    return;
  }
  isSending.value = true;
  const res = await sendMessage(activeRoom.value, messageText.value);
  if (res?.ok) {
    messageText.value = '';
  }
  isSending.value = false;
}

async function handleRetryMessage(item) {
  if (!activeRoom.value) {
    return;
  }
  await sendMessage(activeRoom.value, item.text, item.clientId);
}

function handleNoteInput(event) {
  if (!activeRoom.value) {
    return;
  }
  editNoteDraft(activeRoom.value, event.target.value);
}

async function handleSaveNote() {
  if (!activeRoom.value) {
    return;
  }
  await saveNote(activeRoom.value);
}
</script>

<template>
  <div class="app-shell">
    <div class="sr-only" role="status" aria-live="polite" aria-atomic="true">
      {{ politeAnnouncement }}
    </div>
    <div class="sr-only" role="alert" aria-live="assertive" aria-atomic="true">
      {{ assertiveAnnouncement }}
    </div>

    <header class="app-header">
      <h1>Salon temps réel (v3)</h1>
      <div class="header-right">
        <div class="status-badge" :class="statusClass">
          État : <strong>{{ statusLabel }}</strong>
        </div>
        <button
          v-if="isAuthenticated"
          type="button"
          class="btn-disconnect"
          @click="handleLogout"
        >
          Se déconnecter
        </button>
      </div>
    </header>

    <div v-if="error" class="error-banner">
      {{ error }}
    </div>

    <div v-if="infoMessage" class="info-banner">
      {{ infoMessage }}
    </div>

    <section v-if="!isAuthenticated" class="login-card" aria-label="Connexion">
      <h2>Connexion</h2>
      <form class="login-form" @submit.prevent="handleLogin">
        <div class="field-group">
          <label for="username-input">Nom d'utilisateur</label>
          <input
            id="username-input"
            v-model="username"
            type="text"
            autocomplete="username"
            required
            :disabled="isLoggingIn"
          />
        </div>
        <div class="field-group">
          <label for="password-input">Mot de passe</label>
          <input
            id="password-input"
            v-model="password"
            type="password"
            autocomplete="current-password"
            required
            :disabled="isLoggingIn"
          />
        </div>
        <button type="submit" class="btn-connect" :disabled="isLoggingIn">
          {{ isLoggingIn ? 'Connexion...' : 'Se connecter' }}
        </button>
      </form>
      <p class="demo-hint">
        Comptes de démonstration : <code>alice</code> (staff) / <code>bob</code> / <code>carol</code>
      </p>
    </section>

    <div v-else class="workspace">
      <aside class="sidebar">
        <nav class="panel" aria-label="Salons de discussion">
          <h2>Salons</h2>
          <ul class="room-list">
            <li v-for="room in availableRooms" :key="room" class="room-row">
              <button
                type="button"
                class="room-btn"
                :class="{
                  active: activeRoom === room,
                  joined: joinedRooms.includes(room),
                }"
                :aria-current="activeRoom === room ? 'page' : undefined"
                :disabled="!isConnected"
                @click="handleSelectRoom(room)"
              >
                <span class="room-marker" aria-hidden="true">{{
                  activeRoom === room ? '●' : '○'
                }}</span>
                <span>{{ room }}</span>
              </button>
              <button
                v-if="isConnected && joinedRooms.includes(room)"
                type="button"
                class="leave-btn"
                :aria-label="`Quitter le salon ${room}`"
                @click="handleLeaveRoom(room)"
              >
                Quitter
              </button>
            </li>
          </ul>
        </nav>

        <section class="panel" aria-label="Utilisateurs présents">
          <h2>Présents ({{ activePresence.length }})</h2>
          <div v-if="!activeRoom" class="empty-side">Aucun salon actif</div>
          <ul v-else-if="activePresence.length > 0" class="presence-list">
            <li v-for="user in activePresence" :key="user" class="presence-item">
              {{ user }}
            </li>
          </ul>
          <div v-else class="empty-side">Personne pour le moment</div>
        </section>
      </aside>

      <section class="chat-panel" aria-label="Discussion du salon">
        <div class="room-header">
          <h2>
            {{ activeRoom ? `Salon : ${activeRoom}` : 'Aucun salon sélectionné' }}
          </h2>
        </div>

        <div class="messages-list" aria-label="Messages du salon">
          <div v-if="!activeRoom" class="empty-state">
            Sélectionnez un salon pour discuter.
          </div>
          <div v-else-if="activeMessages.length === 0" class="empty-state">
            Aucun message dans ce salon.
          </div>
          <div v-for="msg in activeMessages" :key="msg.id" class="message-item">
            <span class="message-meta">
              <strong>#{{ msg.id }}</strong>
              [{{ new Date(msg.at).toLocaleTimeString() }}]
              <em>{{ msg.author }}</em> :
            </span>
            <span class="message-text">{{ msg.text }}</span>
          </div>
          <div
            v-for="item in activeOutbox"
            :key="item.clientId"
            class="message-item message-pending"
          >
            <span class="message-meta">
              <em>{{ currentUser }}</em>
              ({{ item.status === 'sending' ? 'envoi en cours…' : 'échec' }}) :
            </span>
            <span class="message-text">{{ item.text }}</span>
            <span v-if="item.status === 'failed'" class="pending-actions">
              <button
                type="button"
                class="retry-btn"
                @click="handleRetryMessage(item)"
              >
                Renvoyer
              </button>
              <button
                type="button"
                class="dismiss-btn"
                @click="dismissFailedMessage(activeRoom, item.clientId)"
              >
                Supprimer
              </button>
            </span>
          </div>
        </div>

        <div class="typing-indicator" aria-hidden="true">
          {{ typingLabel }}
        </div>

        <form class="message-form" @submit.prevent="handleSendMessage">
          <div class="form-row">
            <label for="message-input">Message :</label>
            <input
              id="message-input"
              v-model="messageText"
              type="text"
              placeholder="Votre message..."
              :disabled="!activeRoom || isSending"
              @input="handleMessageInput"
            />
            <button type="submit" :disabled="!activeRoom || isSending">
              {{ isSending ? 'Envoi en cours...' : 'Envoyer' }}
            </button>
          </div>
        </form>

        <section
          v-if="activeRoom && activeNote"
          class="note-section"
          aria-label="Note partagée du salon"
        >
          <div class="note-header">
            <h3>
              Note partagée (version {{ activeNote.version
              }}<span v-if="activeNote.updatedBy"
                >, modifiée par {{ activeNote.updatedBy }}</span
              >)
            </h3>
            <button
              type="button"
              class="note-save-btn"
              :disabled="!isConnected || !activeNoteDirty || Boolean(activeNoteConflict)"
              @click="handleSaveNote"
            >
              Enregistrer
            </button>
          </div>

          <div v-if="activeNoteConflict" class="conflict-banner">
            <p class="conflict-title">
              Conflit détecté : la note a été modifiée par
              <strong>{{ activeNoteConflict.serverNote.updatedBy }}</strong>
              (version {{ activeNoteConflict.serverNote.version }}). Votre brouillon est conservé.
            </p>
            <pre class="conflict-preview">{{ activeNoteConflict.serverNote.text }}</pre>
            <div class="conflict-actions">
              <button
                type="button"
                class="conflict-btn-secondary"
                @click="acceptServerNote(activeRoom)"
              >
                Reprendre la version du serveur
              </button>
              <button
                type="button"
                class="conflict-btn-primary"
                @click="applyDraftOverServerNote(activeRoom)"
              >
                Appliquer mon texte par-dessus
              </button>
            </div>
          </div>

          <label for="shared-note-input" class="sr-only">Texte de la note partagée</label>
          <textarea
            id="shared-note-input"
            class="note-textarea"
            rows="4"
            placeholder="Rédigez une note partagée pour ce salon..."
            :value="activeNoteDraft"
            :disabled="!isConnected"
            @input="handleNoteInput"
          />
        </section>
      </section>
    </div>
  </div>
</template>

<style scoped>
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.app-shell {
  max-width: 920px;
  margin: 1.5rem auto;
  font-family: system-ui, -apple-system, sans-serif;
  border: 1px solid #ccc;
  border-radius: 8px;
  padding: 1.25rem;
  background-color: #fafafa;
}

.app-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  border-bottom: 2px solid #ddd;
  padding-bottom: 0.75rem;
  margin-bottom: 1rem;
  gap: 0.75rem;
}

.app-header h1 {
  font-size: 1.3rem;
  margin: 0;
}

.header-right {
  display: flex;
  align-items: center;
  gap: 0.6rem;
}

.status-badge {
  padding: 0.3rem 0.6rem;
  border-radius: 4px;
  font-size: 0.85rem;
}

.status-connected {
  background-color: #d4edda;
  color: #155724;
}

.status-connecting {
  background-color: #fff3cd;
  color: #856404;
}

.status-disconnected {
  background-color: #f8d7da;
  color: #721c24;
}

.login-card {
  max-width: 400px;
  margin: 2rem auto;
  padding: 1.25rem;
  background: #fff;
  border: 1px solid #ddd;
  border-radius: 6px;
}

.login-card h2 {
  margin: 0 0 1rem 0;
  font-size: 1.1rem;
}

.login-form {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}

.field-group {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

.field-group label {
  font-weight: 500;
  font-size: 0.9rem;
}

.field-group input {
  padding: 0.5rem;
  border: 1px solid #ccc;
  border-radius: 4px;
}

.demo-hint {
  margin: 1rem 0 0 0;
  font-size: 0.82rem;
  color: #666;
}

.btn-connect {
  padding: 0.5rem 0.9rem;
  background-color: #28a745;
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
}

.btn-disconnect {
  padding: 0.35rem 0.75rem;
  background-color: #dc3545;
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 0.85rem;
}

.error-banner {
  background-color: #f8d7da;
  color: #721c24;
  padding: 0.6rem 0.8rem;
  border-radius: 4px;
  margin-bottom: 1rem;
}

.info-banner {
  background-color: #d1ecf1;
  color: #0c5460;
  padding: 0.6rem 0.8rem;
  border-radius: 4px;
  margin-bottom: 1rem;
}

.message-pending {
  opacity: 0.8;
  font-style: italic;
}

.pending-actions {
  margin-left: 0.5rem;
  display: inline-flex;
  gap: 0.35rem;
}

.retry-btn {
  padding: 0.15rem 0.5rem;
  font-size: 0.78rem;
  background-color: #0066cc;
  color: #fff;
  border: none;
  border-radius: 3px;
  cursor: pointer;
}

.dismiss-btn {
  padding: 0.15rem 0.5rem;
  font-size: 0.78rem;
  background-color: #fff;
  color: #666;
  border: 1px solid #ccc;
  border-radius: 3px;
  cursor: pointer;
}

.workspace {
  display: grid;
  grid-template-columns: 220px 1fr;
  gap: 1rem;
}

.sidebar {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.panel {
  background: #fff;
  border: 1px solid #ddd;
  border-radius: 6px;
  padding: 0.75rem;
}

.panel h2 {
  font-size: 0.95rem;
  margin: 0 0 0.5rem 0;
  border-bottom: 1px solid #eee;
  padding-bottom: 0.35rem;
}

.room-list,
.presence-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}

.room-row {
  display: flex;
  gap: 0.35rem;
  align-items: center;
}

.room-btn {
  flex: 1;
  display: flex;
  gap: 0.4rem;
  align-items: center;
  text-align: left;
  padding: 0.4rem 0.55rem;
  background: #f5f5f5;
  border: 1px solid #ddd;
  border-radius: 4px;
  cursor: pointer;
}

.room-btn.joined {
  border-color: #8ab4f8;
}

.room-btn.active {
  background: #e3f2fd;
  border-color: #0066cc;
  font-weight: 600;
}

.room-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.leave-btn {
  padding: 0.35rem 0.5rem;
  font-size: 0.75rem;
  background: #fff;
  color: #a71d2a;
  border: 1px solid #e0a0a7;
  border-radius: 4px;
  cursor: pointer;
}

.presence-item {
  font-size: 0.9rem;
  padding: 0.2rem 0.3rem;
}

.empty-side {
  font-size: 0.85rem;
  color: #777;
  font-style: italic;
}

.chat-panel {
  display: flex;
  flex-direction: column;
  background: #fff;
  border: 1px solid #ddd;
  border-radius: 6px;
  padding: 0.75rem;
}

.room-header h2 {
  font-size: 1rem;
  margin: 0 0 0.75rem 0;
  border-bottom: 1px solid #eee;
  padding-bottom: 0.4rem;
}

.messages-list {
  min-height: 280px;
  max-height: 400px;
  overflow-y: auto;
  border: 1px solid #eee;
  border-radius: 4px;
  padding: 0.75rem;
  margin-bottom: 0.4rem;
  background: #fcfcfc;
}

.empty-state {
  color: #777;
  font-style: italic;
  text-align: center;
  margin-top: 2rem;
}

.message-item {
  margin-bottom: 0.45rem;
  padding: 0.2rem 0;
  border-bottom: 1px solid #f2f2f2;
}

.message-meta {
  color: #555;
  margin-right: 0.4rem;
  font-size: 0.9rem;
}

.message-text {
  word-break: break-word;
}

.typing-indicator {
  min-height: 1.25rem;
  font-size: 0.85rem;
  color: #666;
  font-style: italic;
  margin-bottom: 0.4rem;
}

.message-form {
  display: flex;
  flex-direction: column;
}

.form-row {
  display: flex;
  gap: 0.5rem;
  align-items: center;
}

.form-row label {
  font-weight: 500;
  font-size: 0.9rem;
}

.form-row input {
  flex: 1;
  padding: 0.5rem;
  border: 1px solid #ccc;
  border-radius: 4px;
}

.form-row button {
  padding: 0.5rem 1.1rem;
  background-color: #0066cc;
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
}

.form-row button:disabled {
  background-color: #99c2ff;
  cursor: not-allowed;
}

.note-section {
  margin-top: 1rem;
  padding-top: 0.75rem;
  border-top: 2px solid #eee;
}

.note-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 0.5rem;
}

.note-header h3 {
  font-size: 0.95rem;
  margin: 0;
}

.note-save-btn {
  padding: 0.3rem 0.75rem;
  font-size: 0.85rem;
  background-color: #28a745;
  color: #fff;
  border: none;
  border-radius: 4px;
  cursor: pointer;
}

.note-save-btn:disabled {
  background-color: #a3d5ae;
  cursor: not-allowed;
}

.note-textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 0.5rem;
  border: 1px solid #ccc;
  border-radius: 4px;
  font-family: inherit;
  resize: vertical;
}

.conflict-banner {
  background-color: #fff3cd;
  border: 1px solid #ffeeba;
  color: #856404;
  border-radius: 4px;
  padding: 0.65rem;
  margin-bottom: 0.6rem;
}

.conflict-title {
  margin: 0 0 0.4rem 0;
  font-size: 0.88rem;
}

.conflict-preview {
  margin: 0 0 0.5rem 0;
  padding: 0.45rem;
  background: #fff;
  border: 1px solid #e6dbb9;
  border-radius: 4px;
  white-space: pre-wrap;
  font-size: 0.85rem;
  color: #333;
}

.conflict-actions {
  display: flex;
  gap: 0.5rem;
}

.conflict-btn-primary {
  padding: 0.35rem 0.7rem;
  font-size: 0.82rem;
  background-color: #0066cc;
  color: #fff;
  border: none;
  border-radius: 4px;
  cursor: pointer;
}

.conflict-btn-secondary {
  padding: 0.35rem 0.7rem;
  font-size: 0.82rem;
  background-color: #fff;
  color: #333;
  border: 1px solid #ccc;
  border-radius: 4px;
  cursor: pointer;
}
</style>
