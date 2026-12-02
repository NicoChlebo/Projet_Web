import { scryptSync, timingSafeEqual } from 'node:crypto';

const DUMMY_SALT = '00000000000000000000000000000000';
const DUMMY_HASH = Buffer.alloc(64);

const USERS = new Map([
  [
    'alice',
    {
      id: 'u-alice',
      username: 'alice',
      roles: ['staff'],
      salt: '0fa01718feb099c6eee6d761f9c26cd4',
      passwordHash:
        '9a4f107f8eac7c879b5498fafe3bd78acac536c86d9bb20df2b0aab1ea3775549ff847cd99dfd5c0a0ba58288e659f14cf1c32126952ad68ae4b1cdd8936927d',
    },
  ],
  [
    'bob',
    {
      id: 'u-bob',
      username: 'bob',
      roles: [],
      salt: '74d89072cbe1750c9dad4fe35c85cce7',
      passwordHash:
        '3fc0096e44dd2c203fdba3d2c4695e87c2f7e7bb8623250c2a50ef7bfe105c17868a95ea79ee3ba8308d81367212e4bec28b61d40523679fba518ef41fa7834f',
    },
  ],
  [
    'carol',
    {
      id: 'u-carol',
      username: 'carol',
      roles: [],
      salt: '552c3fbbb4d7a718324efe3dc7883da5',
      passwordHash:
        '577d26f18c854a0dcb35efd65e701f1a5c06b531304ca02918723f0e458a6cbd06c9b2d82cd6036b1ad36198cac5a1be12a5c6bbcadb9cbc360325868319fd91',
    },
  ],
]);

export function verifyCredentials(username, password) {
  if (typeof username !== 'string' || typeof password !== 'string') {
    return null;
  }
  const normalized = username.trim().toLowerCase();
  const user = USERS.get(normalized);
  if (!user) {
    scryptSync(password, DUMMY_SALT, 64);
    timingSafeEqual(DUMMY_HASH, DUMMY_HASH);
    return null;
  }
  const derived = scryptSync(password, user.salt, 64);
  const expected = Buffer.from(user.passwordHash, 'hex');
  if (derived.length !== expected.length || !timingSafeEqual(derived, expected)) {
    return null;
  }
  return {
    id: user.id,
    name: user.username,
    roles: [...user.roles],
  };
}
