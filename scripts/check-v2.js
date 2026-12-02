const assert = require('node:assert/strict');
const { io } = require('../client/node_modules/socket.io-client');

const URL = process.env.SERVER_URL || 'http://localhost:3000';
const STAGE = Number(process.env.STAGE || 3);

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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

async function runStage1() {
  console.log('--- Stage 1: Identification et connexion Socket.IO ---');

  let rejectedEmpty = false;
  try {
    await connectClient({});
  } catch (err) {
    assert.equal(err.message, 'invalid_author');
    rejectedEmpty = true;
  }
  assert.equal(rejectedEmpty, true, 'Missing author must be rejected');
  console.log('PASS: connexion sans auteur refusée (invalid_author)');

  let rejectedInvalid = false;
  try {
    await connectClient({ author: 'bad user!@#' });
  } catch (err) {
    assert.equal(err.message, 'invalid_author');
    rejectedInvalid = true;
  }
  assert.equal(rejectedInvalid, true, 'Invalid author must be rejected');
  console.log('PASS: connexion avec auteur invalide refusée (invalid_author)');

  const s1 = await connectClient({ author: 'alice', protocolVersion: 2 });
  const s2 = await connectClient({ author: 'bob', protocolVersion: 2 });
  assert.ok(s1.connected && s2.connected);
  console.log('PASS: connexions valides établies (alice, bob)');

  if (STAGE === 1) {
    const msgPromise = waitForEvent(s2, 'message:new', (m) => m.text === 'bonjour stage 1');
    s1.emit('message:send', { text: 'bonjour stage 1' });
    const received = await msgPromise;
    assert.equal(received.author, 'alice');
    assert.equal(received.text, 'bonjour stage 1');
    assert.ok(typeof received.id === 'number' && typeof received.at === 'string');
    console.log('PASS: diffusion de message Socket.IO opérationnelle');
  }

  s1.disconnect();
  s2.disconnect();
}

async function runStage2() {
  console.log('--- Stage 2: Salons, historique et accusés de réception ---');

  const alice = await connectClient({ author: 'alice', protocolVersion: 2 });
  const bob = await connectClient({ author: 'bob', protocolVersion: 2 });
  const carol = await connectClient({ author: 'carol', protocolVersion: 2 });

  const badJoin = await alice.timeout(3000).emitWithAck('room:join', { room: 'inexistant' });
  assert.equal(badJoin.ok, false);
  assert.equal(badJoin.error.code, 'INVALID_ROOM');
  console.log('PASS: room:join refusé pour un salon inconnu');

  const joinAlice = await alice.timeout(3000).emitWithAck('room:join', { room: 'general' });
  assert.equal(joinAlice.ok, true);
  assert.equal(joinAlice.room, 'general');
  assert.ok(Array.isArray(joinAlice.history));
  assert.ok(Array.isArray(joinAlice.users));

  const joinBob = await bob.timeout(3000).emitWithAck('room:join', { room: 'general' });
  assert.equal(joinBob.ok, true);

  const joinCarol = await carol.timeout(3000).emitWithAck('room:join', { room: 'tech' });
  assert.equal(joinCarol.ok, true);
  console.log('PASS: room:join accepté avec historique et présents');

  const notInRoom = await alice.timeout(3000).emitWithAck('message:send', {
    room: 'tech',
    text: 'non membre',
  });
  assert.equal(notInRoom.ok, false);
  assert.equal(notInRoom.error.code, 'NOT_IN_ROOM');
  console.log('PASS: message:send refusé dans un salon non rejoint');

  const emptyAck = await alice.timeout(3000).emitWithAck('message:send', {
    room: 'general',
    text: '   ',
  });
  assert.equal(emptyAck.ok, false);
  assert.equal(emptyAck.error.code, 'EMPTY_MESSAGE');
  console.log('PASS: message:send refusé si texte vide');

  const longAck = await alice.timeout(3000).emitWithAck('message:send', {
    room: 'general',
    text: 'a'.repeat(2001),
  });
  assert.equal(longAck.ok, false);
  assert.equal(longAck.error.code, 'MESSAGE_TOO_LONG');
  console.log('PASS: message:send refusé si texte > 2000 caractères');

  let carolReceivedGeneral = false;
  carol.on('message:new', (m) => {
    if (m.room === 'general') {
      carolReceivedGeneral = true;
    }
  });

  const bobReceives = waitForEvent(bob, 'message:new', (m) => m.text === 'salut general');
  const sendAck = await alice.timeout(3000).emitWithAck('message:send', {
    room: 'general',
    text: 'salut general',
    author: 'usurpateur',
    id: 999999,
  });
  assert.equal(sendAck.ok, true);
  assert.equal(sendAck.message.author, 'alice');
  assert.notEqual(sendAck.message.id, 999999);
  assert.equal(sendAck.message.room, 'general');

  const bobMsg = await bobReceives;
  assert.equal(bobMsg.id, sendAck.message.id);
  assert.equal(bobMsg.author, 'alice');

  await wait(150);
  assert.equal(carolReceivedGeneral, false, 'Carol in tech must not receive general messages');
  console.log('PASS: diffusion isolée par salon et accusé de réception conforme');

  const lateJoin = await carol.timeout(3000).emitWithAck('room:join', { room: 'general' });
  assert.equal(lateJoin.ok, true);
  assert.ok(lateJoin.history.some((m) => m.id === sendAck.message.id));
  console.log('PASS: historique retourné à l’arrivée dans le salon');

  const leaveAck = await carol.timeout(3000).emitWithAck('room:leave', { room: 'general' });
  assert.equal(leaveAck.ok, true);
  const afterLeave = await carol.timeout(3000).emitWithAck('message:send', {
    room: 'general',
    text: 'apres depart',
  });
  assert.equal(afterLeave.ok, false);
  assert.equal(afterLeave.error.code, 'NOT_IN_ROOM');
  console.log('PASS: room:leave retire la socket du salon');

  alice.disconnect();
  bob.disconnect();
  carol.disconnect();
  await wait(100);
}

async function runStage3() {
  console.log('--- Stage 3: Présence multi-onglets et indicateur de saisie ---');

  const bob = await connectClient({ author: 'bob', protocolVersion: 2 });
  await bob.timeout(3000).emitWithAck('room:join', { room: 'random' });

  const alice1 = await connectClient({ author: 'alice', protocolVersion: 2 });
  const pAfterAlice1 = waitForEvent(
    bob,
    'presence:update',
    (p) => p.room === 'random' && p.users.includes('alice') && p.users.includes('bob')
  );
  await alice1.timeout(3000).emitWithAck('room:join', { room: 'random' });
  const list1 = await pAfterAlice1;
  assert.equal(list1.users.filter((u) => u === 'alice').length, 1);

  const alice2 = await connectClient({ author: 'alice', protocolVersion: 2 });
  const joinAlice2 = await alice2.timeout(3000).emitWithAck('room:join', { room: 'random' });
  assert.equal(joinAlice2.users.filter((u) => u === 'alice').length, 1);
  console.log('PASS: présence dédoublonnée pour un utilisateur avec deux onglets');

  alice1.disconnect();
  await wait(150);
  const checkBob = await bob.timeout(3000).emitWithAck('room:join', { room: 'random' });
  assert.ok(checkBob.users.includes('alice'), 'Alice must remain present while second tab is open');
  console.log('PASS: utilisateur reste présent après fermeture du premier onglet');

  let aliceSawOwnTyping = false;
  alice2.on('typing:update', () => {
    aliceSawOwnTyping = true;
  });

  const typingStartPromise = waitForEvent(
    bob,
    'typing:update',
    (t) => t.room === 'random' && t.users.includes('alice')
  );
  alice2.volatile.emit('typing:start', { room: 'random' });
  await typingStartPromise;
  await wait(100);
  assert.equal(aliceSawOwnTyping, false, 'Sender must not receive own typing:update');
  console.log('PASS: indicateur de saisie reçu par les autres membres du salon uniquement');

  const typingStopPromise = waitForEvent(
    bob,
    'typing:update',
    (t) => t.room === 'random' && !t.users.includes('alice')
  );
  alice2.volatile.emit('typing:stop', { room: 'random' });
  await typingStopPromise;
  console.log('PASS: indicateur de saisie effacé sur typing:stop');

  const typingBeforeCrash = waitForEvent(
    bob,
    'typing:update',
    (t) => t.room === 'random' && t.users.includes('alice')
  );
  alice2.volatile.emit('typing:start', { room: 'random' });
  await typingBeforeCrash;

  const typingClearedOnDisconnect = waitForEvent(
    bob,
    'typing:update',
    (t) => t.room === 'random' && !t.users.includes('alice')
  );
  const presenceClearedOnDisconnect = waitForEvent(
    bob,
    'presence:update',
    (p) => p.room === 'random' && !p.users.includes('alice')
  );

  alice2.disconnect();
  await Promise.all([typingClearedOnDisconnect, presenceClearedOnDisconnect]);
  console.log('PASS: disparition de la saisie et de la présence à la fermeture du dernier onglet');

  bob.disconnect();
}

async function main() {
  await runStage1();
  if (STAGE >= 2) {
    await runStage2();
  }
  if (STAGE >= 3) {
    await runStage3();
  }
  console.log(`ALL CHECKS PASSED (STAGE=${STAGE})`);
}

main().catch((err) => {
  console.error('CHECK FAILED:', err);
  process.exit(1);
});
