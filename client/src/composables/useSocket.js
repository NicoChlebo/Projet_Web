import { ref, reactive, onUnmounted } from 'vue';
import { io } from 'socket.io-client';

const TYPING_THROTTLE_MS = 2000;
const TYPING_IDLE_STOP_MS = 2500;
const NOTE_DEBOUNCE_MS = 800;

function generateClientId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function useSocket() {
  const status = ref('disconnected');
  const disconnectReason = ref('');
  const error = ref('');
  const infoMessage = ref('');
  const isAuthenticated = ref(false);
  const currentUser = ref('');
  const userRoles = ref([]);
  const availableRooms = ref([]);
  const joinedRooms = ref([]);
  const activeRoom = ref('');
  const messagesByRoom = reactive({});
  const presenceByRoom = reactive({});
  const typingByRoom = reactive({});
  const outboxByRoom = reactive({});
  const notesByRoom = reactive({});
  const noteDraftByRoom = reactive({});
  const noteDirtyByRoom = reactive({});
  const noteConflictByRoom = reactive({});
  const lastRemoteMessage = ref(null);
  const lastPresenceEvent = ref(null);
  const lastSyncNotice = ref(null);
  const lastRemoteNoteUpdate = ref(null);

  const maxIdByRoom = {};
  const noteSaveTimers = {};
  let serverInstanceId = null;
  let socket = null;
  let authToken = null;
  let lastTypingSentAt = 0;
  let typingRoom = '';
  let typingIdleTimer = null;

  function ensureRoomState(room) {
    if (!messagesByRoom[room]) {
      messagesByRoom[room] = [];
    }
    if (!presenceByRoom[room]) {
      presenceByRoom[room] = [];
    }
    if (!typingByRoom[room]) {
      typingByRoom[room] = [];
    }
    if (!outboxByRoom[room]) {
      outboxByRoom[room] = [];
    }
    if (!notesByRoom[room]) {
      notesByRoom[room] = {
        room,
        version: 0,
        text: '',
        updatedBy: null,
        updatedAt: null,
      };
    }
    if (noteDraftByRoom[room] === undefined) {
      noteDraftByRoom[room] = '';
    }
    if (noteDirtyByRoom[room] === undefined) {
      noteDirtyByRoom[room] = false;
    }
  }

  function updateMaxId(room, id) {
    if (typeof id === 'number' && id > (maxIdByRoom[room] || 0)) {
      maxIdByRoom[room] = id;
    }
  }

  function addMessageToRoom(message) {
    ensureRoomState(message.room);
    const list = messagesByRoom[message.room];
    if (list.some((m) => m.id === message.id)) {
      return false;
    }
    list.push(message);
    list.sort((a, b) => a.id - b.id);
    updateMaxId(message.room, message.id);
    return true;
  }

  function applyIncomingNote(note, fromBroadcast = false) {
    if (!note?.room) {
      return;
    }
    const room = note.room;
    ensureRoomState(room);
    const previous = notesByRoom[room];
    const isNewVersion =
      note.version !== previous.version || note.text !== previous.text;
    notesByRoom[room] = { ...note };

    if (noteDirtyByRoom[room] && noteDraftByRoom[room] !== note.text) {
      noteConflictByRoom[room] = { serverNote: { ...note } };
    } else {
      noteDraftByRoom[room] = note.text;
      noteDirtyByRoom[room] = false;
      delete noteConflictByRoom[room];
    }

    if (
      fromBroadcast &&
      isNewVersion &&
      note.updatedBy &&
      note.updatedBy !== currentUser.value
    ) {
      lastRemoteNoteUpdate.value = { ...note, receivedAt: Date.now() };
    }
  }

  function clearLocalTypingState(emitStop = true) {
    if (typingIdleTimer) {
      clearTimeout(typingIdleTimer);
      typingIdleTimer = null;
    }
    if (emitStop && typingRoom && socket && socket.connected) {
      socket.volatile.emit('typing:stop', { room: typingRoom });
    }
    typingRoom = '';
    lastTypingSentAt = 0;
  }

  function clearAllNoteTimers() {
    for (const room of Object.keys(noteSaveTimers)) {
      clearTimeout(noteSaveTimers[room]);
      delete noteSaveTimers[room];
    }
  }

  function resetSessionState() {
    clearAllNoteTimers();
    authToken = null;
    serverInstanceId = null;
    isAuthenticated.value = false;
    currentUser.value = '';
    userRoles.value = [];
    availableRooms.value = [];
    joinedRooms.value = [];
    activeRoom.value = '';
    for (const key of Object.keys(maxIdByRoom)) {
      delete maxIdByRoom[key];
    }
  }

  function ensureSocket() {
    if (socket) {
      return socket;
    }

    socket = io({
      autoConnect: false,
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      auth: (cb) => cb({ token: authToken, protocolVersion: 2 }),
    });

    socket.on('connect', async () => {
      status.value = 'connected';
      disconnectReason.value = '';
      error.value = '';

      const roomsToRejoin =
        joinedRooms.value.length > 0
          ? [...joinedRooms.value]
          : [activeRoom.value || 'general'];

      for (const room of roomsToRejoin) {
        await joinRoom(room, room === (activeRoom.value || roomsToRejoin[0]), true);
      }
    });

    socket.on('disconnect', (reason) => {
      status.value = 'disconnected';
      disconnectReason.value = reason;
      clearLocalTypingState(false);
    });

    socket.on('connect_error', (err) => {
      if (err.message === 'token_expired') {
        socket.disconnect();
        resetSessionState();
        status.value = 'disconnected';
        error.value = 'Votre session a expiré. Veuillez vous reconnecter.';
        return;
      }
      if (err.message === 'missing_token' || err.message === 'invalid_token') {
        socket.disconnect();
        resetSessionState();
        status.value = 'disconnected';
        error.value = 'Jeton invalide. Veuillez vous reconnecter.';
        return;
      }
      if (err.message === 'too_many_connections') {
        socket.disconnect();
        status.value = 'error';
        error.value = 'Trop de connexions simultanées ouvertes pour ce compte.';
        return;
      }
      if (err.description === 403) {
        socket.disconnect();
        status.value = 'error';
        error.value = 'Connexion refusée : origine non autorisée.';
        return;
      }
      if (!authToken) {
        socket.disconnect();
        status.value = 'disconnected';
        return;
      }
      status.value = 'reconnecting';
      error.value = 'Serveur injoignable, tentative de reconnexion...';
    });

    socket.io.on('reconnect_attempt', () => {
      if (!authToken) {
        socket.disconnect();
        return;
      }
      status.value = 'reconnecting';
    });

    socket.on('rooms:list', (payload) => {
      if (Array.isArray(payload?.rooms)) {
        availableRooms.value = payload.rooms;
      }
    });

    socket.on('message:new', (message) => {
      if (message?.room) {
        const added = addMessageToRoom(message);
        if (added && message.author !== currentUser.value) {
          lastRemoteMessage.value = message;
        }
      }
    });

    socket.on('note:updated', (note) => {
      applyIncomingNote(note, true);
    });

    socket.on('presence:update', (payload) => {
      if (payload?.room && Array.isArray(payload.users)) {
        ensureRoomState(payload.room);
        const previous = presenceByRoom[payload.room];
        const next = payload.users;
        if (previous.length > 0 && payload.room === activeRoom.value) {
          const joined = next.filter(
            (u) => !previous.includes(u) && u !== currentUser.value
          );
          const left = previous.filter(
            (u) => !next.includes(u) && u !== currentUser.value
          );
          if (joined.length > 0) {
            lastPresenceEvent.value = {
              room: payload.room,
              type: 'join',
              user: joined[0],
              at: Date.now(),
            };
          } else if (left.length > 0) {
            lastPresenceEvent.value = {
              room: payload.room,
              type: 'leave',
              user: left[0],
              at: Date.now(),
            };
          }
        }
        presenceByRoom[payload.room] = next;
      }
    });

    socket.on('typing:update', (payload) => {
      if (payload?.room && Array.isArray(payload.users)) {
        ensureRoomState(payload.room);
        typingByRoom[payload.room] = payload.users.filter((u) => u !== currentUser.value);
      }
    });

    return socket;
  }

  async function login(username, password) {
    error.value = '';
    infoMessage.value = '';
    disconnectReason.value = '';
    try {
      const res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: String(username ?? '').trim(),
          password: String(password ?? ''),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        error.value = data?.error?.message || 'Identifiants invalides.';
        return { ok: false, error: error.value };
      }
      authToken = data.token;
      currentUser.value = data.user.name;
      userRoles.value = Array.isArray(data.user.roles) ? data.user.roles : [];
      isAuthenticated.value = true;

      const s = ensureSocket();
      status.value = 'connecting';
      if (s.connected) {
        s.disconnect();
      }
      s.connect();
      return { ok: true, user: data.user };
    } catch {
      error.value = 'Impossible de joindre le serveur de connexion.';
      return { ok: false, error: error.value };
    }
  }

  function logout() {
    clearLocalTypingState(true);
    if (socket) {
      socket.disconnect();
    }
    resetSessionState();
    status.value = 'disconnected';
    error.value = '';
    infoMessage.value = '';
  }

  async function joinRoom(room, setActive = true, isReconnect = false) {
    if (!socket || !socket.connected) {
      error.value = 'Impossible de rejoindre un salon hors ligne.';
      return { ok: false, error: { code: 'OFFLINE', message: error.value } };
    }
    error.value = '';
    const payload = { room };
    const knownMaxId = maxIdByRoom[room];
    if (isReconnect && typeof knownMaxId === 'number' && knownMaxId > 0) {
      payload.afterId = knownMaxId;
      if (serverInstanceId) {
        payload.serverInstanceId = serverInstanceId;
      }
    }
    try {
      const response = await socket.timeout(5000).emitWithAck('room:join', payload);
      if (!response?.ok) {
        error.value = response?.error?.message || 'Impossible de rejoindre ce salon.';
        return response;
      }
      ensureRoomState(room);
      if (response.serverInstanceId) {
        serverInstanceId = response.serverInstanceId;
      }
      const incoming = Array.isArray(response.history) ? response.history : [];
      if (response.resynced || !isReconnect || knownMaxId === undefined) {
        messagesByRoom[room] = [...incoming].sort((a, b) => a.id - b.id);
        maxIdByRoom[room] =
          messagesByRoom[room].length > 0
            ? messagesByRoom[room][messagesByRoom[room].length - 1].id
            : 0;
        if (response.resynced) {
          const notice = `Historique du salon ${room} rechargé après une coupure prolongée ou un redémarrage.`;
          infoMessage.value = notice;
          lastSyncNotice.value = { room, text: notice, at: Date.now() };
        }
      } else {
        let recovered = 0;
        for (const msg of incoming) {
          if (addMessageToRoom(msg)) {
            recovered += 1;
          }
        }
        if (recovered > 0) {
          const notice = `${recovered} message${recovered > 1 ? 's' : ''} manqué${recovered > 1 ? 's' : ''} récupéré${recovered > 1 ? 's' : ''} dans ${room}.`;
          infoMessage.value = notice;
          lastSyncNotice.value = { room, text: notice, at: Date.now() };
        }
      }
      if (response.note) {
        applyIncomingNote(response.note, false);
      }
      presenceByRoom[room] = Array.isArray(response.users) ? [...response.users] : [];
      if (!joinedRooms.value.includes(room)) {
        joinedRooms.value.push(room);
      }
      if (setActive) {
        if (typingRoom && typingRoom !== room) {
          clearLocalTypingState(true);
        }
        activeRoom.value = room;
      }
      return response;
    } catch {
      error.value = 'Le serveur n’a pas répondu à la demande de salon.';
      return { ok: false, error: { code: 'ACK_TIMEOUT', message: error.value } };
    }
  }

  async function leaveRoom(room) {
    if (!socket || !socket.connected) {
      error.value = 'Impossible de quitter un salon hors ligne.';
      return { ok: false, error: { code: 'OFFLINE', message: error.value } };
    }
    if (typingRoom === room) {
      clearLocalTypingState(true);
    }
    error.value = '';
    try {
      const response = await socket.timeout(5000).emitWithAck('room:leave', { room });
      if (!response?.ok) {
        error.value = response?.error?.message || 'Impossible de quitter ce salon.';
        return response;
      }
      joinedRooms.value = joinedRooms.value.filter((r) => r !== room);
      presenceByRoom[room] = [];
      typingByRoom[room] = [];
      if (activeRoom.value === room) {
        activeRoom.value = joinedRooms.value[0] || '';
      }
      return response;
    } catch {
      error.value = 'Le serveur n’a pas répondu à la sortie du salon.';
      return { ok: false, error: { code: 'ACK_TIMEOUT', message: error.value } };
    }
  }

  async function sendMessage(room, text, existingClientId = null) {
    ensureRoomState(room);
    const clientId = existingClientId || generateClientId();
    const outbox = outboxByRoom[room];
    let pending = outbox.find((item) => item.clientId === clientId);

    if (!socket || !socket.connected) {
      error.value = 'Envoi impossible : connexion perdue. Votre texte est conservé.';
      return { ok: false, clientId, error: { code: 'OFFLINE', message: error.value } };
    }

    if (!pending) {
      pending = { clientId, text, status: 'sending', error: '' };
      outbox.push(pending);
    } else {
      pending.status = 'sending';
      pending.error = '';
    }

    clearLocalTypingState(true);
    error.value = '';

    try {
      const response = await socket
        .timeout(5000)
        .emitWithAck('message:send', { room, text, clientId });
      if (!response?.ok) {
        const msg = response?.error?.message || "Erreur lors de l'envoi du message.";
        error.value = msg;
        pending.status = 'failed';
        pending.error = msg;
        return { ...response, clientId };
      }
      const idx = outbox.findIndex((item) => item.clientId === clientId);
      if (idx !== -1) {
        outbox.splice(idx, 1);
      }
      if (response.message) {
        addMessageToRoom(response.message);
      }
      return { ...response, clientId };
    } catch {
      const msg = 'Aucune réponse du serveur (délai dépassé). Vous pouvez renvoyer sans doublon.';
      error.value = msg;
      pending.status = 'failed';
      pending.error = msg;
      return { ok: false, clientId, error: { code: 'ACK_TIMEOUT', message: msg } };
    }
  }

  function dismissFailedMessage(room, clientId) {
    ensureRoomState(room);
    const outbox = outboxByRoom[room];
    const idx = outbox.findIndex((item) => item.clientId === clientId);
    if (idx !== -1) {
      outbox.splice(idx, 1);
    }
  }

  async function saveNote(room, textOverride = null, baseVersionOverride = null) {
    ensureRoomState(room);
    if (noteSaveTimers[room]) {
      clearTimeout(noteSaveTimers[room]);
      delete noteSaveTimers[room];
    }
    if (!socket || !socket.connected) {
      error.value = 'Enregistrement de la note impossible hors ligne. Votre brouillon est conservé.';
      return { ok: false, error: { code: 'OFFLINE', message: error.value } };
    }
    const text = textOverride !== null ? textOverride : noteDraftByRoom[room];
    const baseVersion =
      baseVersionOverride !== null
        ? baseVersionOverride
        : notesByRoom[room].version;
    error.value = '';
    try {
      const response = await socket
        .timeout(5000)
        .emitWithAck('note:update', { room, baseVersion, text });
      if (!response?.ok) {
        if (response?.error?.code === 'VERSION_CONFLICT' && response.currentNote) {
          notesByRoom[room] = { ...response.currentNote };
          noteConflictByRoom[room] = { serverNote: { ...response.currentNote } };
          error.value = response.error.message;
        } else {
          error.value = response?.error?.message || 'Erreur lors de la sauvegarde de la note.';
        }
        return response;
      }
      if (response.note) {
        notesByRoom[room] = { ...response.note };
        noteDraftByRoom[room] = response.note.text;
        noteDirtyByRoom[room] = false;
        delete noteConflictByRoom[room];
      }
      return response;
    } catch {
      error.value = 'Délai dépassé lors de la sauvegarde de la note. Votre brouillon est conservé.';
      return { ok: false, error: { code: 'ACK_TIMEOUT', message: error.value } };
    }
  }

  function editNoteDraft(room, newText) {
    ensureRoomState(room);
    noteDraftByRoom[room] = newText;
    noteDirtyByRoom[room] = newText !== notesByRoom[room].text;
    if (noteSaveTimers[room]) {
      clearTimeout(noteSaveTimers[room]);
    }
    if (!noteConflictByRoom[room] && noteDirtyByRoom[room]) {
      noteSaveTimers[room] = setTimeout(() => {
        saveNote(room);
      }, NOTE_DEBOUNCE_MS);
    }
  }

  function acceptServerNote(room) {
    ensureRoomState(room);
    if (noteSaveTimers[room]) {
      clearTimeout(noteSaveTimers[room]);
      delete noteSaveTimers[room];
    }
    const serverNote = noteConflictByRoom[room]?.serverNote || notesByRoom[room];
    notesByRoom[room] = { ...serverNote };
    noteDraftByRoom[room] = serverNote.text;
    noteDirtyByRoom[room] = false;
    delete noteConflictByRoom[room];
    error.value = '';
  }

  async function applyDraftOverServerNote(room) {
    ensureRoomState(room);
    const serverNote = noteConflictByRoom[room]?.serverNote || notesByRoom[room];
    const draft = noteDraftByRoom[room];
    delete noteConflictByRoom[room];
    return saveNote(room, draft, serverNote.version);
  }

  function notifyTyping(room) {
    if (!socket || !socket.connected || !room) {
      return;
    }
    if (typingRoom && typingRoom !== room) {
      clearLocalTypingState(true);
    }
    const now = Date.now();
    if (now - lastTypingSentAt >= TYPING_THROTTLE_MS) {
      socket.volatile.emit('typing:start', { room });
      lastTypingSentAt = now;
      typingRoom = room;
    }
    if (typingIdleTimer) {
      clearTimeout(typingIdleTimer);
    }
    typingIdleTimer = setTimeout(() => {
      clearLocalTypingState(true);
    }, TYPING_IDLE_STOP_MS);
  }

  function stopTyping() {
    clearLocalTypingState(true);
  }

  onUnmounted(() => {
    clearAllNoteTimers();
    clearLocalTypingState(true);
    if (socket) {
      socket.removeAllListeners();
      socket.disconnect();
      socket = null;
    }
    authToken = null;
  });

  return {
    status,
    disconnectReason,
    error,
    infoMessage,
    isAuthenticated,
    currentUser,
    userRoles,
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
  };
}
