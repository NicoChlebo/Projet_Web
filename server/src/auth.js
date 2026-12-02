import jwt from 'jsonwebtoken';

const MIN_SECRET_LENGTH = 32;

export function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (typeof secret !== 'string' || secret.trim().length < MIN_SECRET_LENGTH) {
    console.error(
      `Configuration error: JWT_SECRET must be set and at least ${MIN_SECRET_LENGTH} characters long.`
    );
    process.exit(1);
  }
  return secret;
}

export function signUserToken(user, secret, expiresIn = process.env.JWT_EXPIRES_IN || '15m') {
  return jwt.sign(
    {
      sub: user.id,
      name: user.name,
      roles: user.roles,
    },
    secret,
    {
      algorithm: 'HS256',
      expiresIn,
    }
  );
}

export function verifyUserToken(token, secret) {
  if (typeof token !== 'string' || token.trim().length === 0) {
    return { ok: false, error: 'missing_token' };
  }
  try {
    const claims = jwt.verify(token, secret, { algorithms: ['HS256'] });
    if (
      !claims ||
      typeof claims !== 'object' ||
      typeof claims.sub !== 'string' ||
      typeof claims.name !== 'string'
    ) {
      return { ok: false, error: 'invalid_token' };
    }
    return {
      ok: true,
      user: {
        id: claims.sub,
        name: claims.name,
        roles: Array.isArray(claims.roles) ? claims.roles : [],
      },
      expiresAt: typeof claims.exp === 'number' ? claims.exp * 1000 : null,
    };
  } catch (err) {
    return {
      ok: false,
      error: err?.name === 'TokenExpiredError' ? 'token_expired' : 'invalid_token',
    };
  }
}
