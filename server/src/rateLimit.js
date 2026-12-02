export function createBucket({ capacity, refillPerSecond }) {
  let tokens = capacity;
  let last = Date.now();

  return {
    take(now = Date.now()) {
      const elapsed = Math.max(0, (now - last) / 1000);
      tokens = Math.min(capacity, tokens + elapsed * refillPerSecond);
      last = now;
      if (tokens < 1) {
        return false;
      }
      tokens -= 1;
      return true;
    },
    lastUsed() {
      return last;
    },
  };
}

export function createRateLimiter({
  capacity = 5,
  refillPerSecond = 1,
  maxViolations = 10,
  staleMs = 5 * 60 * 1000,
} = {}) {
  const buckets = new Map();
  const violations = new Map();

  function purge(now = Date.now()) {
    for (const [userId, bucket] of buckets.entries()) {
      if (now - bucket.lastUsed() > staleMs) {
        buckets.delete(userId);
        violations.delete(userId);
      }
    }
  }

  const purgeTimer = setInterval(() => purge(), 60 * 1000);
  if (typeof purgeTimer.unref === 'function') {
    purgeTimer.unref();
  }

  function consume(userId, now = Date.now()) {
    let bucket = buckets.get(userId);
    if (!bucket) {
      bucket = createBucket({ capacity, refillPerSecond });
      buckets.set(userId, bucket);
    }
    if (bucket.take(now)) {
      violations.delete(userId);
      return { allowed: true, shouldDisconnect: false };
    }
    const count = (violations.get(userId) || 0) + 1;
    violations.set(userId, count);
    return {
      allowed: false,
      shouldDisconnect: count >= maxViolations,
    };
  }

  function size() {
    return buckets.size;
  }

  function stop() {
    clearInterval(purgeTimer);
  }

  return { consume, purge, size, stop };
}

export function createConnectionLimiter(maxPerUser = 5) {
  const socketsByUser = new Map();

  function tryRegister(userId, socketId) {
    let set = socketsByUser.get(userId);
    if (!set) {
      set = new Set();
      socketsByUser.set(userId, set);
    }
    if (set.size >= maxPerUser) {
      return false;
    }
    set.add(socketId);
    return true;
  }

  function unregister(userId, socketId) {
    const set = socketsByUser.get(userId);
    if (!set) {
      return;
    }
    set.delete(socketId);
    if (set.size === 0) {
      socketsByUser.delete(userId);
    }
  }

  function count(userId) {
    return socketsByUser.get(userId)?.size || 0;
  }

  return { tryRegister, unregister, count };
}
