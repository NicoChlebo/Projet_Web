import { ref, onUnmounted } from 'vue';
import { io } from 'socket.io-client';

export function useSocket() {
  const status = ref('disconnected');
  const disconnectReason = ref('');
  const error = ref('');
  const currentUser = ref('');
  const messages = ref([]);

  let socket = null;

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

    socket.on('connect', () => {
      status.value = 'connected';
      disconnectReason.value = '';
      error.value = '';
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

    socket.on('message:new', (message) => {
      if (!messages.value.some((m) => m.id === message.id)) {
        messages.value.push(message);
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
    }
  }

  async function sendMessage(text) {
    if (!socket || !socket.connected) {
      error.value = 'Impossible d’envoyer : vous êtes déconnecté.';
      return { ok: false, error: { code: 'OFFLINE', message: error.value } };
    }
    error.value = '';
    try {
      const response = await socket.timeout(5000).emitWithAck('message:send', { text });
      if (!response?.ok) {
        error.value = response?.error?.message || "Erreur lors de l'envoi.";
      }
      return response;
    } catch {
      error.value = 'Le serveur n’a pas répondu dans le délai imparti.';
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
    messages,
    connect,
    disconnect,
    sendMessage,
  };
}
