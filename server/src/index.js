import express from 'express';
import http from 'node:http';
import { Server } from 'socket.io';
import { ALLOWED_ROOMS, validateAuthor, validateTextMessage } from './validation.js';

const app = express();
const server = http.createServer(app);
const PORT = Number(process.env.PORT) || 3000;

const io = new Server(server, {
  maxHttpBufferSize: 16 * 1024,
});

let nextId = 1;

io.use((socket, next) => {
  const res = validateAuthor(socket.handshake.auth?.author);
  if (!res.valid) {
    return next(new Error('invalid_author'));
  }
  socket.data.author = res.author;
  next();
});

io.on('connection', (socket) => {
  const author = socket.data.author;
  socket.join(`user:${author}`);
  socket.emit('rooms:list', { rooms: ALLOWED_ROOMS });

  socket.on('message:send', (payload, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    try {
      const textRes = validateTextMessage(payload?.text);
      if (!textRes.valid) {
        return reply({ ok: false, error: textRes.error });
      }
      const message = {
        id: nextId++,
        author,
        text: textRes.text,
        at: new Date().toISOString(),
      };
      reply({ ok: true, message });
      io.emit('message:new', message);
    } catch {
      reply({
        ok: false,
        error: { code: 'INTERNAL_ERROR', message: 'Erreur interne du serveur.' },
      });
    }
  });
});

server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
