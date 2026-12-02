const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { io } = require('../client/node_modules/socket.io-client');
const jwt = require('../server/node_modules/jsonwebtoken');

const URL = process.env.SERVER_URL || 'http://localhost:3000';
const JWT_SECRET = process.env.JWT_SECRET;

function connectClient(auth, options = {}) {
  return new Promise((resolve, reject) => {
    const socket = io(URL, {
      auth,
      reconnection: false,
      ...options,
    });
    const timer = setTimeout(() => {
      socket.disconnect();
      reject(new Error('Connection timeout'));
    }, 3000);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('connect_error', (err) => {
      clearTimeout(timer);
      socket.disconnect();
      reject(err);
    });
  });
}

function makeAlgNoneToken(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.`;
}

async function run() {
  assert.ok(JWT_SECRET && JWT_SECRET.length >= 32, 'JWT_SECRET (>=32 chars) must be set');

  const serverEntry = path.resolve(__dirname, '../server/src/index.js');
  const noSecretRes = spawnSync(process.execPath, [serverEntry], {
    env: { ...process.env, JWT_SECRET: '' },
    encoding: 'utf8',
    timeout: 3000,
  });
  assert.notEqual(noSecretRes.status, 0);
  const shortSecretRes = spawnSync(process.execPath, [serverEntry], {
    env: { ...process.env, JWT_SECRET: 'too-short' },
    encoding: 'utf8',
    timeout: 3000,
  });
  assert.notEqual(shortSecretRes.status, 0);
  console.log('PASS: le serveur refuse de démarrer sans JWT_SECRET suffisant');

  const malformedRes = await fetch(`${URL}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{bad json',
  });
  assert.equal(malformedRes.status, 400);

  const badTypeRes = await fetch(`${URL}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 123, password: true }),
  });
  assert.equal(badTypeRes.status, 400);

  const unknownUserRes = await fetch(`${URL}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'inconnu', password: 'wrong' }),
  });
  const unknownBody = await unknownUserRes.json();
  const wrongPassRes = await fetch(`${URL}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'alice', password: 'wrong' }),
  });
  const wrongPassBody = await wrongPassRes.json();
  assert.equal(unknownUserRes.status, 401);
  assert.equal(wrongPassRes.status, 401);
  assert.deepEqual(unknownBody, wrongPassBody);
  console.log('PASS: POST /api/login valide les entrées et renvoie une erreur 401 uniforme');

  const loginRes = await fetch(`${URL}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'alice', password: 'alice123' }),
  });
  assert.equal(loginRes.status, 200);
  const loginData = await loginRes.json();
  assert.ok(typeof loginData.token === 'string');
  assert.equal(loginData.user.name, 'alice');
  console.log('PASS: POST /api/login délivre un jeton JWT pour un compte valide');

  const rejectCases = [
    ['jeton absent', {}, 'missing_token'],
    ['jeton malformé', { token: 'not.a.valid.jwt' }, 'invalid_token'],
    [
      'jeton expiré',
      {
        token: jwt.sign({ sub: 'u-alice', name: 'alice', roles: ['staff'] }, JWT_SECRET, {
          algorithm: 'HS256',
          expiresIn: -10,
        }),
      },
      'token_expired',
    ],
    [
      'mauvais secret',
      {
        token: jwt.sign(
          { sub: 'u-alice', name: 'alice', roles: ['staff'] },
          'other-secret-that-is-at-least-32-chars-long',
          { algorithm: 'HS256', expiresIn: '5m' }
        ),
      },
      'invalid_token',
    ],
    [
      'alg: none',
      {
        token: makeAlgNoneToken({
          sub: 'u-alice',
          name: 'alice',
          roles: ['staff'],
          exp: Math.floor(Date.now() / 1000) + 300,
        }),
      },
      'invalid_token',
    ],
  ];

  for (const [label, auth, expectedError] of rejectCases) {
    let rejected = false;
    try {
      await connectClient(auth);
    } catch (err) {
      assert.equal(err.message, expectedError);
      rejected = true;
    }
    assert.equal(rejected, true, `${label} must be rejected`);
    console.log(`PASS: refus Socket.IO (${label} -> ${expectedError})`);
  }

  const alice = await connectClient({ token: loginData.token, author: 'usurpateur' });
  const joinAck = await alice.timeout(3000).emitWithAck('room:join', { room: 'general' });
  assert.equal(joinAck.ok, true);
  const sendAck = await alice.timeout(3000).emitWithAck('message:send', {
    room: 'general',
    text: 'identité issue du jeton',
    author: 'usurpateur',
  });
  assert.equal(sendAck.ok, true);
  assert.equal(sendAck.message.author, 'alice');
  alice.disconnect();
  console.log('PASS: identité issue uniquement du jeton (author forgé ignoré)');

  const pollEvil = await fetch(`${URL}/socket.io/?EIO=4&transport=polling`, {
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(pollEvil.status, 403);

  let wsEvilRejected = false;
  try {
    await connectClient(
      { token: loginData.token },
      {
        transports: ['websocket'],
        extraHeaders: { Origin: 'https://evil.example' },
      }
    );
  } catch {
    wsEvilRejected = true;
  }
  assert.equal(wsEvilRejected, true);

  const wsAllowed = await connectClient(
    { token: loginData.token },
    {
      transports: ['websocket'],
      extraHeaders: { Origin: 'http://localhost:5173' },
    }
  );
  assert.ok(wsAllowed.connected);
  wsAllowed.disconnect();
  console.log('PASS: origine non prévue refusée en long polling et en WebSocket, origine autorisée acceptée');

  console.log('ALL CHECKS PASSED (v2.5)');
}

run().catch((err) => {
  console.error('CHECK FAILED:', err);
  process.exit(1);
});
