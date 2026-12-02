import express from 'express';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { Server } from 'socket.io';
import { verifyCredentials } from './users.js';
import { getJwtSecret, signUserToken, verifyUserToken } from './auth.js';
import {
  ALL_ROOM_IDS,
  roomChannel,
  authorizeRoomAccess,
  getAccessibleRooms,
} from './rooms.js';
import {
  loginSchema,
  roomJoinSchema,
  roomLeaveSchema,
  typingSchema,
  noteUpdateSchema,
  parsePayload,
  parseMessagePayload,
} from './schemas.js';
import { createRateLimiter, createConnectionLimiter } from './rateLimit.js';

const JWT_SECRET = getJwtSecret();
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '15m';
const ALLOWED_ORIGINS = new Set(
  (process.env.ALLOWED_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
);

const app = express();
const server = http.createServer(app);
const PORT = Number(process.env.PORT) || 3000;
const MAX_HISTORY = Number(process.env.HISTORY_SIZE) || 50;
const TYPING_TIMEOUT_MS = 3500;
const MAX_CONNECTIONS_PER_USER = Number(process.env.MAX_CONNECTIONS_PER_USER) || 5;
const CLIENT_ID_TTL_MS = 10 * 60 * 1000;
const MAX_CLIENT_ID_CACHE = 2000;
const SERVER_INSTANCE_ID = randomUUID();

const messageRateLimiter = createRateLimiter({
  capacity: Number(process.env.RATE_LIMIT_CAPACITY) || 5,
  refillPerSecond: Number(process.env.RATE_LIMIT_REFILL) || 1,
  maxViolations: Number(process.env.RATE_LIMIT_MAX_VIOLATIONS) || 10,
});

const controlRateLimiter = createRateLimiter({
  capacity: 20,
  refillPerSecond: 5,
  maxViolations: 15,
});

const connectionLimiter = createConnectionLimiter(MAX_CONNECTIONS_PER_USER);

app.use(express.json({ limit: '4kb' }));

app.use((err, req, res, next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({
      error: { code: 'invalid_json', message: 'Corps JSON invalide.' },
    });
  }
  next(err);
});

app.post('/api/login', (req, res) => {
  const parsed = parsePayload(loginSchema, req.body);
  if (!parsed.ok) {
    return res.status(400).json({
      error: {
        code: 'invalid_payload',
        message: 'Nom d’utilisateur et mot de passe requis.',
      },
    });
  }
  const { username, password } = parsed.data;
  const user = verifyCredentials(username, password);
  if (!user) {
    return res.status(401).json({
      error: {
        code: 'invalid_credentials',
        message: 'Identifiants invalides.',
      },
    });
  }
  const token = signUserToken(user, JWT_SECRET, JWT_EXPIRES_IN);
  return res.status(200).json({
    token,
    user,
    expiresIn: JWT_EXPIRES_IN,
  });
});

const io = new Server(server, {
  maxHttpBufferSize: 16 * 1024,
  cors: {
    origin: (origin, callback) => {
      callback(null, origin === undefined || ALLOWED_ORIGINS.has(origin));
    },
    methods: ['GET', 'POST'],
  },
  allowRequest: (req, callback) => {
    const origin = req.headers.origin;
    const allowed = origin === undefined || ALLOWED_ORIGINS.has(origin);
    callback(null, allowed);
  },
});

const histories = new Map(ALL_ROOM_IDS.map((room) => [room, []]));
const notes = new Map(
  ALL_ROOM_IDS.map((room) => [
    room,
    { room, version: 0, text: '', updatedBy: null, updatedAt: null },
  ])
);
const lastIdByRoom = new Map(ALL_ROOM_IDS.map((room) => [room, 0]));
const evictedUpToByRoom = new Map(ALL_ROOM_IDS.map((room) => [room, 0]));
const typingByRoom = new Map(ALL_ROOM_IDS.map((room) => [room, new Map()]));
const recentClientIds = new Map();

function purgeClientIds(now = Date.now()) {
  for (const [key, entry] of recentClientIds.entries()) {
    if (entry.expiresAt <= now) {
      recentClientIds.delete(key);
    }
  }
  while (recentClientIds.size > MAX_CLIENT_ID_CACHE) {
    const oldestKey = recentClientIds.keys().next().value;
    recentClientIds.delete(oldestKey);
  }
}

const clientIdPurgeTimer = setInterval(() => purgeClientIds(), 60 * 1000);
if (typeof clientIdPurgeTimer.unref === 'function') {
  clientIdPurgeTimer.unref();
}

function getRoomUsers(room, excludeSocketId = null) {
  const channel = roomChannel(room);
  const socketIds = io.sockets.adapter.rooms.get(channel);
  if (!socketIds) {
    return [];
  }
  const users = new Set();
  for (const id of socketIds) {
    if (id === excludeSocketId) {
      continue;
    }
    const clientSocket = io.sockets.sockets.get(id);
    if (clientSocket?.data?.author) {
      users.add(clientSocket.data.author);
    }
  }
  return Array.from(users).sort();
}

function getTypingUsers(room) {
  const roomMap = typingByRoom.get(room);
  if (!roomMap) {
    return [];
  }
  const users = new Set();
  for (const entry of roomMap.values()) {
    users.add(entry.author);
  }
  return Array.from(users).sort();
}

function clearTyping(room, socket, shouldBroadcast = true) {
  const roomMap = typingByRoom.get(room);
  if (!roomMap) {
    return;
  }
  const existing = roomMap.get(socket.id);
  if (!existing) {
    return;
  }
  clearTimeout(existing.timer);
  roomMap.delete(socket.id);
  if (shouldBroadcast) {
    socket.to(roomChannel(room)).volatile.emit('typing:update', {
      room,
      users: getTypingUsers(room),
    });
  }
}

function enforceRateLimit(limiter, userId, socket, reply) {
  const check = limiter.consume(userId);
  if (!check.allowed) {
    reply({
      ok: false,
      error: {
        code: 'RATE_LIMITED',
        message: 'Trop de messages envoyés trop vite.',
      },
    });
    if (check.shouldDisconnect) {
      socket.disconnect(true);
    }
    return false;
  }
  return true;
}

function computeRoomSync(room, afterId, clientServerInstanceId) {
  const roomHistory = histories.get(room) || [];
  const lastId = lastIdByRoom.get(room) || 0;
  const evictedUpTo = evictedUpToByRoom.get(room) || 0;

  if (afterId === undefined) {
    return {
      history: [...roomHistory],
      resynced: false,
      truncated: false,
    };
  }

  const serverRestarted =
    (clientServerInstanceId !== undefined && clientServerInstanceId !== SERVER_INSTANCE_ID) ||
    afterId > lastId;

  if (serverRestarted) {
    return {
      history: [...roomHistory],
      resynced: true,
      truncated: true,
    };
  }

  if (evictedUpTo > 0 && afterId < evictedUpTo) {
    return {
      history: [...roomHistory],
      resynced: true,
      truncated: true,
    };
  }

  return {
    history: roomHistory.filter((m) => m.id > afterId),
    resynced: false,
    truncated: false,
  };
}

io.use((socket, next) => {
  const result = verifyUserToken(socket.handshake.auth?.token, JWT_SECRET);
  if (!result.ok) {
    return next(new Error(result.error));
  }
  if (!connectionLimiter.tryRegister(result.user.id, socket.id)) {
    return next(new Error('too_many_connections'));
  }
  socket.data.user = result.user;
  socket.data.author = result.user.name;
  socket.data.expiresAt = result.expiresAt;
  next();
});

io.on('connection', (socket) => {
  const user = socket.data.user;
  const author = user.name;
  socket.join(`user:${user.id}`);
  socket.emit('rooms:list', {
    rooms: getAccessibleRooms(user),
    serverInstanceId: SERVER_INSTANCE_ID,
  });

  socket.on('room:join', (payload, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    try {
      if (!enforceRateLimit(controlRateLimiter, user.id, socket, reply)) {
        return;
      }
      const parsed = parsePayload(roomJoinSchema, payload);
      if (!parsed.ok) {
        return reply({ ok: false, error: parsed.error });
      }
      const access = authorizeRoomAccess(user, parsed.data.room);
      if (!access.ok) {
        return reply({ ok: false, error: access.error });
      }
      const { room } = access;
      const channel = roomChannel(room);
      socket.join(channel);
      const sync = computeRoomSync(
        room,
        parsed.data.afterId,
        parsed.data.serverInstanceId
      );
      const users = getRoomUsers(room);
      reply({
        ok: true,
        room,
        serverInstanceId: SERVER_INSTANCE_ID,
        history: sync.history,
        resynced: sync.resynced,
        truncated: sync.truncated,
        users,
        note: { ...notes.get(room) },
      });
      io.to(channel).emit('presence:update', { room, users });
    } catch {
      reply({
        ok: false,
        error: { code: 'INTERNAL_ERROR', message: 'Erreur interne du serveur.' },
      });
    }
  });

  socket.on('room:leave', (payload, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    try {
      if (!enforceRateLimit(controlRateLimiter, user.id, socket, reply)) {
        return;
      }
      const parsed = parsePayload(roomLeaveSchema, payload);
      if (!parsed.ok) {
        return reply({ ok: false, error: parsed.error });
      }
      const access = authorizeRoomAccess(user, parsed.data.room);
      if (!access.ok) {
        return reply({ ok: false, error: access.error });
      }
      const { room } = access;
      const channel = roomChannel(room);
      if (!socket.rooms.has(channel)) {
        return reply({
          ok: false,
          error: {
            code: 'NOT_IN_ROOM',
            message: "Vous n'êtes pas membre de ce salon.",
          },
        });
      }
      clearTyping(room, socket, true);
      socket.leave(channel);
      const users = getRoomUsers(room);
      reply({ ok: true, room });
      io.to(channel).emit('presence:update', { room, users });
    } catch {
      reply({
        ok: false,
        error: { code: 'INTERNAL_ERROR', message: 'Erreur interne du serveur.' },
      });
    }
  });

  socket.on('message:send', (payload, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    try {
      if (!enforceRateLimit(messageRateLimiter, user.id, socket, reply)) {
        return;
      }
      const parsed = parseMessagePayload(payload);
      if (!parsed.ok) {
        return reply({ ok: false, error: parsed.error });
      }
      const access = authorizeRoomAccess(user, parsed.data.room);
      if (!access.ok) {
        return reply({ ok: false, error: access.error });
      }
      const { room } = access;
      const channel = roomChannel(room);
      if (!socket.rooms.has(channel)) {
        return reply({
          ok: false,
          error: {
            code: 'NOT_IN_ROOM',
            message: "Vous devez rejoindre le salon avant d'y envoyer un message.",
          },
        });
      }
      const clientId = parsed.data.clientId;
      if (clientId) {
        const dedupKey = `${user.id}:${room}:${clientId}`;
        const existing = recentClientIds.get(dedupKey);
        if (existing && existing.expiresAt > Date.now()) {
          return reply({ ok: true, message: existing.message, deduplicated: true });
        }
      }
      clearTyping(room, socket, true);
      const nextId = (lastIdByRoom.get(room) || 0) + 1;
      lastIdByRoom.set(room, nextId);
      const message = {
        id: nextId,
        room,
        author,
        text: parsed.data.text,
        at: new Date().toISOString(),
      };
      if (clientId) {
        message.clientId = clientId;
      }
      const roomHistory = histories.get(room);
      roomHistory.push(message);
      while (roomHistory.length > MAX_HISTORY) {
        const evicted = roomHistory.shift();
        evictedUpToByRoom.set(room, evicted.id);
      }
      if (clientId) {
        const dedupKey = `${user.id}:${room}:${clientId}`;
        recentClientIds.set(dedupKey, {
          message,
          expiresAt: Date.now() + CLIENT_ID_TTL_MS,
        });
        if (recentClientIds.size > MAX_CLIENT_ID_CACHE) {
          purgeClientIds();
        }
      }
      reply({ ok: true, message });
      io.to(channel).emit('message:new', message);
    } catch {
      reply({
        ok: false,
        error: { code: 'INTERNAL_ERROR', message: 'Erreur interne du serveur.' },
      });
    }
  });

  socket.on('note:update', (payload, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    try {
      if (!enforceRateLimit(messageRateLimiter, user.id, socket, reply)) {
        return;
      }
      const parsed = parsePayload(noteUpdateSchema, payload);
      if (!parsed.ok) {
        return reply({ ok: false, error: parsed.error });
      }
      const access = authorizeRoomAccess(user, parsed.data.room);
      if (!access.ok) {
        return reply({ ok: false, error: access.error });
      }
      const { room } = access;
      const channel = roomChannel(room);
      if (!socket.rooms.has(channel)) {
        return reply({
          ok: false,
          error: {
            code: 'NOT_IN_ROOM',
            message: 'Vous devez rejoindre le salon avant de modifier sa note.',
          },
        });
      }
      const current = notes.get(room);
      if (parsed.data.baseVersion !== current.version) {
        return reply({
          ok: false,
          error: {
            code: 'VERSION_CONFLICT',
            message: 'Conflit de version : la note a été modifiée par quelqu’un d’autre.',
          },
          currentNote: { ...current },
        });
      }
      const updated = {
        room,
        version: current.version + 1,
        text: parsed.data.text,
        updatedBy: author,
        updatedAt: new Date().toISOString(),
      };
      notes.set(room, updated);
      reply({ ok: true, note: { ...updated } });
      io.to(channel).emit('note:updated', { ...updated });
    } catch {
      reply({
        ok: false,
        error: { code: 'INTERNAL_ERROR', message: 'Erreur interne du serveur.' },
      });
    }
  });

  socket.on('typing:start', (payload) => {
    try {
      const check = controlRateLimiter.consume(user.id);
      if (!check.allowed) {
        if (check.shouldDisconnect) {
          socket.disconnect(true);
        }
        return;
      }
      const parsed = parsePayload(typingSchema, payload);
      if (!parsed.ok) {
        return;
      }
      const access = authorizeRoomAccess(user, parsed.data.room);
      if (!access.ok) {
        return;
      }
      const { room } = access;
      const channel = roomChannel(room);
      if (!socket.rooms.has(channel)) {
        return;
      }
      const roomMap = typingByRoom.get(room);
      const existing = roomMap.get(socket.id);
      if (existing) {
        clearTimeout(existing.timer);
      }
      const timer = setTimeout(() => {
        roomMap.delete(socket.id);
        io.to(channel).volatile.emit('typing:update', {
          room,
          users: getTypingUsers(room),
        });
      }, TYPING_TIMEOUT_MS);
      roomMap.set(socket.id, { author, timer });
      socket.to(channel).volatile.emit('typing:update', {
        room,
        users: getTypingUsers(room),
      });
    } catch {}
  });

  socket.on('typing:stop', (payload) => {
    try {
      const check = controlRateLimiter.consume(user.id);
      if (!check.allowed) {
        if (check.shouldDisconnect) {
          socket.disconnect(true);
        }
        return;
      }
      const parsed = parsePayload(typingSchema, payload);
      if (!parsed.ok) {
        return;
      }
      const access = authorizeRoomAccess(user, parsed.data.room);
      if (!access.ok) {
        return;
      }
      const { room } = access;
      const channel = roomChannel(room);
      if (!socket.rooms.has(channel)) {
        return;
      }
      clearTyping(room, socket, true);
    } catch {}
  });

  socket.on('disconnecting', () => {
    for (const channel of socket.rooms) {
      if (!channel.startsWith('room:')) {
        continue;
      }
      const room = channel.slice(5);
      clearTyping(room, socket, true);
      const users = getRoomUsers(room, socket.id);
      socket.to(channel).emit('presence:update', { room, users });
    }
  });

  socket.on('disconnect', () => {
    connectionLimiter.unregister(user.id, socket.id);
  });
});

server.on('close', () => {
  clearInterval(clientIdPurgeTimer);
  messageRateLimiter.stop();
  controlRateLimiter.stop();
});

server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
