// lib/ratelimit.js
// Failed-attempt limiter. The MongoDB store keeps counts across restarts and across
// several server processes. The memory store is for tests.

class MemoryStore {
  constructor() {
    this.map = new Map();
  }
  async peek(key) {
    const entry = this.map.get(key);
    return entry && entry.resetAt > Date.now() ? { ...entry } : null;
  }
  async hit(key, windowMs) {
    const now = Date.now();
    const entry = this.map.get(key);
    if (entry && entry.resetAt > now) {
      entry.count += 1;
      return { ...entry };
    }
    const fresh = { count: 1, resetAt: now + windowMs };
    this.map.set(key, fresh);
    return { ...fresh };
  }
  async clear(key) {
    this.map.delete(key);
  }
}

// Model has the fields key (unique), count, resetAt and expireAt (a TTL index removes old rows).
class MongoStore {
  constructor(Model) {
    this.Model = Model;
  }
  async peek(key) {
    const doc = await this.Model.findOne({ key, resetAt: { $gt: new Date() } }).lean();
    return doc ? { count: doc.count, resetAt: doc.resetAt.getTime() } : null;
  }
  async hit(key, windowMs) {
    const now = new Date();
    const live = await this.Model.findOneAndUpdate(
      { key, resetAt: { $gt: now } },
      { $inc: { count: 1 } },
      { returnDocument: "after" }
    ).lean();
    if (live) return { count: live.count, resetAt: live.resetAt.getTime() };

    // No live window: start a new one (this also replaces an expired row with the same key).
    const resetAt = new Date(now.getTime() + windowMs);
    try {
      await this.Model.findOneAndUpdate({ key }, { $set: { count: 1, resetAt, expireAt: resetAt } }, { upsert: true });
    } catch (err) {
      if (err.code !== 11000) throw err; // another request created it first
    }
    return { count: 1, resetAt: resetAt.getTime() };
  }
  async clear(key) {
    await this.Model.deleteOne({ key });
  }
}

function createLimiter({ store, max, windowMs }) {
  return {
    async blocked(key) {
      const entry = await store.peek(key);
      return Boolean(entry && entry.count >= max);
    },
    async fail(key) {
      return store.hit(key, windowMs);
    },
    async reset(key) {
      return store.clear(key);
    }
  };
}

module.exports = { MemoryStore, MongoStore, createLimiter };
