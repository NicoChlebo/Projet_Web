export const ALLOWED_ROOMS = ['general', 'tech', 'random', 'staff'];

export function validateAuthor(author) {
  if (typeof author !== 'string') {
    return { valid: false };
  }
  const trimmed = author.trim();
  if (!/^[a-zA-Z0-9_-]{1,30}$/.test(trimmed)) {
    return { valid: false };
  }
  return { valid: true, author: trimmed };
}

export function validateRoom(room) {
  if (typeof room !== 'string' || !ALLOWED_ROOMS.includes(room)) {
    return {
      valid: false,
      error: {
        code: 'INVALID_ROOM',
        message: 'Salon inconnu ou non autorisé.',
      },
    };
  }
  return { valid: true, room };
}

export function validateTextMessage(text) {
  if (typeof text !== 'string') {
    return {
      valid: false,
      error: {
        code: 'INVALID_PAYLOAD',
        message: 'Le contenu du message est obligatoire.',
      },
    };
  }
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return {
      valid: false,
      error: {
        code: 'EMPTY_MESSAGE',
        message: 'Le message ne peut pas être vide.',
      },
    };
  }
  if (trimmed.length > 2000) {
    return {
      valid: false,
      error: {
        code: 'MESSAGE_TOO_LONG',
        message: 'Le message ne peut pas dépasser 2 000 caractères.',
      },
    };
  }
  return { valid: true, text: trimmed };
}
