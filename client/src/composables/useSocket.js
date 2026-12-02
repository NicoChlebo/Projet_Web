import { ref, reactive, onUnmounted } from 'vue';
import { io } from 'socket.io-client';

const DEFAULT_ROOMS = ['general', 'tech', 'random', 'staff'];

export function useSocket() {
  const status = ref('disconnected');
  const disconnectReason = ref('');
  const error = ref('');
  const currentUser = ref('');
  const availableRooms = ref([...DEFAULT_ROOMS]);
  const joinedRooms = ref([]);
  const activeRoom = ref('');
  const messagesByRoom = reactive({});

  let socket = null;

  function ensureRoomState(room) {
    if (!messagesByRoom[room]) {
      messagesByRoom[room] = [];
    }
  }

  function addMessageToRoom(message) {
    ensureRoomState(message.room);
    const list = messagesByRoom[message.room];
    if (!list.some((m) => m.id === message.id)) {
      list.push(message);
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
        addMessageToRoom(message);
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
      if (!joinedRooms.value.includes(room)) {
        joinedRooms.value.push(room);
      }
      if (setActive) {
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
    error.value = '';
    try {
      const response = await socket.timeout(5000).emitWithAck('room:leave', { room });
      if (!response?.ok) {
        error.value = response?.error?.message || 'Impossible de quitter ce salon.';
        return response;
      }
      joinedRooms.value = joinedRooms.value.filter((r) => r !== room);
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

  onUnmounted(() => {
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
    connect,
    disconnect,
    joinRoom,
    leaveRoom,
    sendMessage,
  };
}
