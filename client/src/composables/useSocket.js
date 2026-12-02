import { ref, reactive, onUnmounted } from 'vue';
import { io } from 'socket.io-client';

const DEFAULT_ROOMS = ['general', 'tech', 'random', 'staff'];
const TYPING_THROTTLE_MS = 2000;
const TYPING_IDLE_STOP_MS = 2500;

export function useSocket() {
  const status = ref('disconnected');
  const disconnectReason = ref('');
  const error = ref('');
  const currentUser = ref('');
  const availableRooms = ref([...DEFAULT_ROOMS]);
  const joinedRooms = ref([]);
  const activeRoom = ref('');
  const messagesByRoom = reactive({});
  const presenceByRoom = reactive({});
  const typingByRoom = reactive({});
  const lastRemoteMessage = ref(null);
  const lastPresenceEvent = ref(null);

  let socket = null;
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
  }

  function addMessageToRoom(message) {
    ensureRoomState(message.room);
    const list = messagesByRoom[message.room];
    if (!list.some((m) => m.id === message.id)) {
      list.push(message);
      return true;
    }
    return false;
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

  function ensureSocket() {
    if (socket) {
      return socket;
    }

    socket = io({
      autoConnect: false,
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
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
        await joinRoom(room, room === (activeRoom.value || roomsToRejoin[0]));
      }
    });

    socket.on('disconnect', (reason) => {
      status.value = 'disconnected';
      disconnectReason.value = reason;
      clearLocalTypingState(false);
    });

    socket.on('connect_error', (err) => {
      if (err.message === 'invalid_author') {
        status.value = 'error';
        error.value = "Nom d'utilisateur invalide (1 à 30 caractères alphanumériques, - ou _).";
        socket.disconnect();
      } else {
        status.value = 'reconnecting';
        error.value = 'Serveur injoignable, tentative de reconnexion...';
      }
    });

    socket.io.on('reconnect_attempt', () => {
      status.value = 'reconnecting';
    });

    socket.on('rooms:list', (payload) => {
      if (Array.isArray(payload?.rooms) && payload.rooms.length > 0) {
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

  function connect(author) {
    const trimmed = String(author ?? '').trim();
    const s = ensureSocket();
    error.value = '';
    disconnectReason.value = '';
    currentUser.value = trimmed;
    s.auth = { author: trimmed, protocolVersion: 2 };
    status.value = 'connecting';
    if (s.connected) {
      s.disconnect();
    }
    s.connect();
  }

  function disconnect() {
    clearLocalTypingState(true);
    if (socket) {
      socket.disconnect();
      status.value = 'disconnected';
      currentUser.value = '';
      joinedRooms.value = [];
      activeRoom.value = '';
    }
  }

  async function joinRoom(room, setActive = true) {
    if (!socket || !socket.connected) {
      error.value = 'Impossible de rejoindre un salon hors ligne.';
      return { ok: false, error: { code: 'OFFLINE', message: error.value } };
    }
    error.value = '';
    try {
      const response = await socket.timeout(5000).emitWithAck('room:join', { room });
      if (!response?.ok) {
        error.value = response?.error?.message || 'Impossible de rejoindre ce salon.';
        return response;
      }
      ensureRoomState(room);
      messagesByRoom[room] = Array.isArray(response.history) ? [...response.history] : [];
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

  async function sendMessage(room, text) {
    if (!socket || !socket.connected) {
      error.value = 'Envoi impossible : connexion perdue. Votre texte est conservé.';
      return { ok: false, error: { code: 'OFFLINE', message: error.value } };
    }
    clearLocalTypingState(true);
    error.value = '';
    try {
      const response = await socket
        .timeout(5000)
        .emitWithAck('message:send', { room, text });
      if (!response?.ok) {
        error.value = response?.error?.message || "Erreur lors de l'envoi du message.";
        return response;
      }
      if (response.message) {
        addMessageToRoom(response.message);
      }
      return response;
    } catch {
      error.value = 'Aucune réponse du serveur (délai dépassé). Votre texte est conservé.';
      return { ok: false, error: { code: 'ACK_TIMEOUT', message: error.value } };
    }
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
    clearLocalTypingState(true);
    if (socket) {
      socket.removeAllListeners();
      socket.disconnect();
      socket = null;
    }
  });

  return {
    status,
    disconnectReason,
    error,
    currentUser,
    availableRooms,
    joinedRooms,
    activeRoom,
    messagesByRoom,
    presenceByRoom,
    typingByRoom,
    lastRemoteMessage,
    lastPresenceEvent,
    connect,
    disconnect,
    joinRoom,
    leaveRoom,
    sendMessage,
    notifyTyping,
    stopTyping,
  };
}
