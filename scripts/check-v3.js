const assert = require('node:assert/strict');
const { io } = require('../client/node_modules/socket.io-client');

const URL = process.env.SERVER_URL || 'http://localhost:3000';
const STAGE = Number(process.env.STAGE || 4);
const HISTORY_SIZE = Number(process.env.HISTORY_SIZE || 10);

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function loginUser(username, password) {
  const res = await fetch(`${URL}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(res.status, 200, `Login failed for ${username}`);
  return res.json();
}

function connectWithToken(token) {
  return new Promise((resolve, reject) => {
    const socket = io(URL, {
      auth: { token, protocolVersion: 2 },
      reconnection: false,
    });
    let initialRooms = null;
    socket.on('rooms:list', (payload) => {
      initialRooms = payload;
    });
    const timer = setTimeout(() => {
      socket.disconnect();
      reject(new Error('Connection timeout'));
    }, 3000);
    socket.once('connect', async () => {
      clearTimeout(timer);
      await wait(50);
      resolve({ socket, initialRooms });
    });
    socket.once('connect_error', (err) => {
      clearTimeout(timer);
      socket.disconnect();
      reject(err);
    });
  });
}

function waitForEvent(socket, event, predicate = () => true, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Timeout waiting for event "${event}"`));
    }, timeoutMs);
    function handler(payload) {
      if (predicate(payload)) {
        clearTimeout(timer);
        socket.off(event, handler);
        resolve(payload);
      }
    }
    socket.on(event, handler);
  });
}

async function runStage1(tokens) {
  console.log('--- Stage 1: Autorisation par salon ---');
  const { socket: alice, initialRooms: aliceRooms } = await connectWithToken(tokens.alice);
  const { socket: bob, initialRooms: bobRooms } = await connectWithToken(tokens.bob);

  assert.ok(aliceRooms.rooms.includes('staff'));
  assert.ok(!bobRooms.rooms.includes('staff'));
  console.log('PASS: rooms:list filtré selon les rôles');

  const bobStaffJoin = await bob.timeout(3000).emitWithAck('room:join', { room: 'staff' });
  assert.equal(bobStaffJoin.ok, false);
  assert.equal(bobStaffJoin.error.code, 'FORBIDDEN');

  for (const hostileRoom of ['inexistant', 'room:staff', 'user:u-alice', '__proto__', 'constructor']) {
    const res = await bob.timeout(3000).emitWithAck('room:join', { room: hostileRoom });
    assert.equal(res.ok, false);
    assert.equal(res.error.code, 'INVALID_ROOM');
  }

  const bobStaffSend = await bob.timeout(3000).emitWithAck('message:send', {
    room: 'staff',
    text: 'intrusion',
  });
  assert.equal(bobStaffSend.ok, false);
  assert.equal(bobStaffSend.error.code, 'FORBIDDEN');

  const aliceStaffJoin = await alice.timeout(3000).emitWithAck('room:join', { room: 'staff' });
  assert.equal(aliceStaffJoin.ok, true);
  const aliceStaffSend = await alice.timeout(3000).emitWithAck('message:send', {
    room: 'staff',
    text: 'message staff autorisé',
  });
  assert.equal(aliceStaffSend.ok, true);
  console.log('PASS: accès au salon staff contrôlé côté serveur');

  alice.disconnect();
  bob.disconnect();
  await wait(100);
}

async function runStage2(tokens) {
  console.log('--- Stage 2: Validation par schéma, rate limit et limite de connexions ---');
  await wait(1100);
  const { socket: bob } = await connectWithToken(tokens.bob);
  const { socket: alice } = await connectWithToken(tokens.alice);
  await bob.timeout(3000).emitWithAck('room:join', { room: 'general' });
  await alice.timeout(3000).emitWithAck('room:join', { room: 'general' });

  const bobMalformed = [undefined, null, 'texte', 123];
  for (const input of bobMalformed) {
    const res = await bob.timeout(3000).emitWithAck('message:send', input);
    assert.equal(res.ok, false);
    assert.equal(res.error.code, 'INVALID_PAYLOAD');
    const serialized = JSON.stringify(res);
    assert.ok(!serialized.includes('ZodError') && !serialized.includes('issues'));
  }

  const aliceMalformed = [[], { room: 42 }, { room: 'general', text: 999 }];
  for (const input of aliceMalformed) {
    const res = await alice.timeout(3000).emitWithAck('message:send', input);
    assert.equal(res.ok, false);
    assert.equal(res.error.code, 'INVALID_PAYLOAD');
    const serialized = JSON.stringify(res);
    assert.ok(!serialized.includes('ZodError') && !serialized.includes('issues'));
  }

  const emptyRes = await bob.timeout(3000).emitWithAck('message:send', {
    room: 'general',
    text: '   ',
  });
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.error.code, 'EMPTY_MESSAGE');

  const longRes = await alice.timeout(3000).emitWithAck('message:send', {
    room: 'general',
    text: 'x'.repeat(2001),
  });
  assert.equal(longRes.ok, false);
  assert.equal(longRes.error.code, 'MESSAGE_TOO_LONG');
  console.log('PASS: validation par schéma Zod sans fuite de détail interne');

  bob.disconnect();
  alice.disconnect();
  await wait(100);

  const { socket: carol1 } = await connectWithToken(tokens.carol);
  const { socket: carol2 } = await connectWithToken(tokens.carol);
  await carol1.timeout(3000).emitWithAck('room:join', { room: 'general' });
  await carol2.timeout(3000).emitWithAck('room:join', { room: 'general' });

  for (let i = 0; i < 3; i += 1) {
    const r = await carol1.timeout(3000).emitWithAck('message:send', {
      room: 'general',
      text: `burst a ${i}`,
    });
    assert.equal(r.ok, true);
  }
  for (let i = 0; i < 2; i += 1) {
    const r = await carol2.timeout(3000).emitWithAck('message:send', {
      room: 'general',
      text: `burst b ${i}`,
    });
    assert.equal(r.ok, true);
  }

  const limitedRes = await carol2.timeout(3000).emitWithAck('message:send', {
    room: 'general',
    text: 'depassement multi-onglets',
  });
  assert.equal(limitedRes.ok, false);
  assert.equal(limitedRes.error.code, 'RATE_LIMITED');
  console.log('PASS: limitation de débit par utilisateur (tous onglets confondus)');

  const disconnectPromise = waitForEvent(
    carol2,
    'disconnect',
    (reason) => reason === 'io server disconnect',
    3000
  );
  for (let i = 0; i < 12; i += 1) {
    if (!carol2.connected) {
      break;
    }
    carol2.emit('message:send', { room: 'general', text: `abuse ${i}` });
  }
  await disconnectPromise;
  console.log('PASS: déconnexion automatique après abus prolongé');

  carol1.disconnect();
  carol2.disconnect();
  await wait(100);

  const opened = [];
  for (let i = 0; i < 5; i += 1) {
    const { socket } = await connectWithToken(tokens.bob);
    opened.push(socket);
  }
  let sixthRejected = false;
  try {
    await connectWithToken(tokens.bob);
  } catch (err) {
    assert.equal(err.message, 'too_many_connections');
    sixthRejected = true;
  }
  assert.equal(sixthRejected, true);
  opened[0].disconnect();
  await wait(100);
  const { socket: replacement } = await connectWithToken(tokens.bob);
  assert.ok(replacement.connected);
  replacement.disconnect();
  for (const s of opened.slice(1)) {
    s.disconnect();
  }
  console.log('PASS: limite de connexions simultanées par utilisateur');
  await wait(100);
}

async function runStage3(tokens) {
  console.log('--- Stage 3: Reprise des messages manqués et idempotence ---');
  await wait(2200);

  const { socket: alice } = await connectWithToken(tokens.alice);
  const { socket: bob } = await connectWithToken(tokens.bob);
  const joinAliceTech = await alice.timeout(3000).emitWithAck('room:join', { room: 'tech' });
  const joinBobTech = await bob.timeout(3000).emitWithAck('room:join', { room: 'tech' });
  const serverInstanceId = joinBobTech.serverInstanceId;
  assert.ok(typeof serverInstanceId === 'string');

  let bobReceivedDupCount = 0;
  bob.on('message:new', (msg) => {
    if (msg.clientId === 'cid-idempotent-1') {
      bobReceivedDupCount += 1;
    }
  });

  const firstSend = await alice.timeout(3000).emitWithAck('message:send', {
    room: 'tech',
    text: 'message idempotent',
    clientId: 'cid-idempotent-1',
  });
  assert.equal(firstSend.ok, true);
  const retrySend = await alice.timeout(3000).emitWithAck('message:send', {
    room: 'tech',
    text: 'message idempotent',
    clientId: 'cid-idempotent-1',
  });
  assert.equal(retrySend.ok, true);
  assert.equal(retrySend.deduplicated, true);
  assert.equal(retrySend.message.id, firstSend.message.id);
  await wait(150);
  assert.equal(bobReceivedDupCount, 1);
  console.log('PASS: idempotence clientId empêche toute double publication');

  const bobLastId = firstSend.message.id;
  bob.disconnect();
  await wait(100);

  const missed1 = await alice.timeout(3000).emitWithAck('message:send', {
    room: 'tech',
    text: 'manqué 1',
  });
  const missed2 = await alice.timeout(3000).emitWithAck('message:send', {
    room: 'tech',
    text: 'manqué 2',
  });
  assert.equal(missed1.ok, true);
  assert.equal(missed2.ok, true);

  const { socket: bobBack } = await connectWithToken(tokens.bob);
  const catchup = await bobBack.timeout(3000).emitWithAck('room:join', {
    room: 'tech',
    afterId: bobLastId,
    serverInstanceId,
  });
  assert.equal(catchup.ok, true);
  assert.equal(catchup.resynced, false);
  assert.equal(catchup.truncated, false);
  assert.deepEqual(
    catchup.history.map((m) => m.id),
    [missed1.message.id, missed2.message.id]
  );

  const upToDate = await bobBack.timeout(3000).emitWithAck('room:join', {
    room: 'tech',
    afterId: missed2.message.id,
    serverInstanceId,
  });
  assert.equal(upToDate.ok, true);
  assert.equal(upToDate.history.length, 0);
  console.log('PASS: reprise ordonnée des messages manqués sans doublon');

  const restartResync = await bobBack.timeout(3000).emitWithAck('room:join', {
    room: 'tech',
    afterId: missed2.message.id,
    serverInstanceId: 'old-server-instance-id',
  });
  assert.equal(restartResync.ok, true);
  assert.equal(restartResync.resynced, true);
  console.log('PASS: détection de redémarrage serveur et resynchronisation');

  await alice.timeout(3000).emitWithAck('room:join', { room: 'random' });
  await bobBack.timeout(3000).emitWithAck('room:join', { room: 'random' });
  await wait(2200);

  const seed = await bobBack.timeout(3000).emitWithAck('message:send', {
    room: 'random',
    text: 'seed random',
  });
  assert.equal(seed.ok, true);
  const beforeGapId = seed.message.id;
  bobBack.disconnect();
  await wait(100);

  const totalToOverflow = HISTORY_SIZE + 2;
  const { socket: carolHelper } = await connectWithToken(tokens.carol);
  await carolHelper.timeout(3000).emitWithAck('room:join', { room: 'random' });
  const senders = [alice, carolHelper];
  for (let i = 0; i < totalToOverflow; i += 1) {
    if (i > 0 && i % 4 === 0) {
      await wait(2200);
    }
    const sender = senders[i % senders.length];
    const r = await sender.timeout(3000).emitWithAck('message:send', {
      room: 'random',
      text: `overflow ${i}`,
    });
    assert.equal(r.ok, true, `Overflow message ${i} failed: ${JSON.stringify(r)}`);
  }

  const { socket: bobGap } = await connectWithToken(tokens.bob);
  const gapSync = await bobGap.timeout(3000).emitWithAck('room:join', {
    room: 'random',
    afterId: beforeGapId,
    serverInstanceId,
  });
  assert.equal(gapSync.ok, true);
  assert.equal(gapSync.resynced, true);
  assert.equal(gapSync.truncated, true);
  assert.equal(gapSync.history.length, HISTORY_SIZE);
  console.log(`PASS: détection de trou (HISTORY_SIZE=${HISTORY_SIZE}) et rechargement historique`);

  alice.disconnect();
  bobGap.disconnect();
  carolHelper.disconnect();
  await wait(100);
}

async function runStage4(tokens) {
  console.log('--- Stage 4: Note partagée versionnée et conflits ---');
  await wait(1500);

  const { socket: alice } = await connectWithToken(tokens.alice);
  const { socket: bob } = await connectWithToken(tokens.bob);

  const joinA = await alice.timeout(3000).emitWithAck('room:join', { room: 'general' });
  const joinB = await bob.timeout(3000).emitWithAck('room:join', { room: 'general' });
  assert.equal(joinA.note.version, joinB.note.version);
  const initialVersion = joinA.note.version;

  const bobReceivesV1 = waitForEvent(
    bob,
    'note:updated',
    (n) => n.room === 'general' && n.version === initialVersion + 1
  );
  const updateA = await alice.timeout(3000).emitWithAck('note:update', {
    room: 'general',
    baseVersion: initialVersion,
    text: 'Note éditée par Alice',
  });
  assert.equal(updateA.ok, true);
  assert.equal(updateA.note.version, initialVersion + 1);
  assert.equal(updateA.note.updatedBy, 'alice');
  const noteV1 = await bobReceivesV1;
  assert.equal(noteV1.text, 'Note éditée par Alice');

  const conflictB = await bob.timeout(3000).emitWithAck('note:update', {
    room: 'general',
    baseVersion: initialVersion,
    text: 'Note concurrente par Bob',
  });
  assert.equal(conflictB.ok, false);
  assert.equal(conflictB.error.code, 'VERSION_CONFLICT');
  assert.equal(conflictB.currentNote.version, initialVersion + 1);
  assert.equal(conflictB.currentNote.text, 'Note éditée par Alice');

  const aliceReceivesV2 = waitForEvent(
    alice,
    'note:updated',
    (n) => n.room === 'general' && n.version === initialVersion + 2
  );
  const resolvedB = await bob.timeout(3000).emitWithAck('note:update', {
    room: 'general',
    baseVersion: conflictB.currentNote.version,
    text: 'Note fusionnée par Bob',
  });
  assert.equal(resolvedB.ok, true);
  assert.equal(resolvedB.note.version, initialVersion + 2);
  const noteV2 = await aliceReceivesV2;
  assert.equal(noteV2.text, 'Note fusionnée par Bob');
  console.log('PASS: note partagée synchronisée et conflit de version détecté sans perte');

  alice.disconnect();
  bob.disconnect();
}

async function main() {
  const [aliceLogin, bobLogin, carolLogin] = await Promise.all([
    loginUser('alice', 'alice123'),
    loginUser('bob', 'bob123'),
    loginUser('carol', 'carol123'),
  ]);
  const tokens = {
    alice: aliceLogin.token,
    bob: bobLogin.token,
    carol: carolLogin.token,
  };

  await runStage1(tokens);
  if (STAGE >= 2) {
    await runStage2(tokens);
  }
  if (STAGE >= 3) {
    await runStage3(tokens);
  }
  if (STAGE >= 4) {
    await runStage4(tokens);
  }
  console.log(`ALL CHECKS PASSED (STAGE=${STAGE})`);
}

main().catch((err) => {
  console.error('CHECK FAILED:', err);
  process.exit(1);
});
