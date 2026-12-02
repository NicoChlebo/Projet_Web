const ROOM_DEFINITIONS = new Map([
  ['general', { id: 'general', name: 'general', requiredRole: null }],
  ['tech', { id: 'tech', name: 'tech', requiredRole: null }],
  ['random', { id: 'random', name: 'random', requiredRole: null }],
  ['staff', { id: 'staff', name: 'staff', requiredRole: 'staff' }],
]);

export const ALL_ROOM_IDS = Array.from(ROOM_DEFINITIONS.keys());

export function roomChannel(roomId) {
  return `room:${roomId}`;
}

export function canAccessRoom(user, roomId) {
  if (typeof roomId !== 'string' || !ROOM_DEFINITIONS.has(roomId)) {
    return false;
  }
  const definition = ROOM_DEFINITIONS.get(roomId);
  if (definition.requiredRole === null) {
    return true;
  }
  const roles = Array.isArray(user?.roles) ? user.roles : [];
  return roles.includes(definition.requiredRole);
}

export function authorizeRoomAccess(user, roomId) {
  if (typeof roomId !== 'string' || !ROOM_DEFINITIONS.has(roomId)) {
    return {
      ok: false,
      error: {
        code: 'INVALID_ROOM',
        message: 'Salon inconnu.',
      },
    };
  }
  if (!canAccessRoom(user, roomId)) {
    return {
      ok: false,
      error: {
        code: 'FORBIDDEN',
        message: "Accès interdit à ce salon.",
      },
    };
  }
  return { ok: true, room: roomId };
}

export function getAccessibleRooms(user) {
  return ALL_ROOM_IDS.filter((roomId) => canAccessRoom(user, roomId));
}
