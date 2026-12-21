// lib/auth.js
// Password hashing and signed login tokens using only Node's built-in crypto.
const crypto = require("crypto");
const { promisify } = require("util");

const scrypt = promisify(crypto.scrypt);

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
const HASH_PREFIX = "scrypt";

// Compare two strings without leaking how many characters matched.
function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = await scrypt(password, salt, SCRYPT.keylen, {
    N: SCRYPT.N,
    r: SCRYPT.r,
    p: SCRYPT.p
  });
  return [
    HASH_PREFIX,
    SCRYPT.N,
    SCRYPT.r,
    SCRYPT.p,
    salt.toString("base64"),
    derived.toString("base64")
  ].join("$");
}

function isHashed(stored) {
  return typeof stored === "string" && stored.startsWith(HASH_PREFIX + "$");
}

// Returns { ok, needsRehash }. Old accounts saved before hashing was added
// still hold a plain text password, so they are accepted once and upgraded.
async function verifyPassword(password, stored) {
  if (typeof password !== "string" || typeof stored !== "string") {
    return { ok: false, needsRehash: false };
  }

  if (!isHashed(stored)) {
    const ok = safeEqual(password, stored);
    return { ok, needsRehash: ok };
  }

  const parts = stored.split("$");
  if (parts.length !== 6) return { ok: false, needsRehash: false };

  const [, N, r, p, saltB64, hashB64] = parts;
  const expected = Buffer.from(hashB64, "base64");
  const derived = await scrypt(password, Buffer.from(saltB64, "base64"), expected.length, {
    N: Number(N),
    r: Number(r),
    p: Number(p)
  });
  const ok = derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  return { ok, needsRehash: false };
}

function b64url(buf) {
  return Buffer.from(buf).toString("base64url");
}

function sign(data, secret) {
  return crypto.createHmac("sha256", secret).update(data).digest();
}

// A token is "<payload>.<signature>".
// The payload holds the username (sub), the role ("voter" or "admin"), the account's
// token version (tv) and the expiry. Raising the account's token version in the database
// cancels every token issued before, which is how logout and password changes work.
function createToken({ sub, role, tv = 0 }, secret, ttlMs = 2 * 60 * 60 * 1000) {
  const payload = b64url(JSON.stringify({ u: sub, r: role, v: tv, exp: Date.now() + ttlMs }));
  return payload + "." + b64url(sign(payload, secret));
}

// Returns { sub, role, tv }, or null if the token is missing, forged or expired.
function verifyToken(token, secret) {
  if (typeof token !== "string") return null;
  const dot = token.indexOf(".");
  if (dot < 1) return null;

  const payload = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1), "base64url");
  const expected = sign(payload, secret);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;

  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (
      typeof data.u !== "string" ||
      typeof data.r !== "string" ||
      !Number.isInteger(data.v) ||
      typeof data.exp !== "number" ||
      data.exp < Date.now()
    ) {
      return null;
    }
    return { sub: data.u, role: data.r, tv: data.v };
  } catch {
    return null;
  }
}

module.exports = { safeEqual, hashPassword, verifyPassword, isHashed, createToken, verifyToken };
