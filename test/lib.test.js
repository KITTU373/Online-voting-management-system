const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");

const { generateCode, normalizeCode, hashCode } = require("../lib/codes");
const { seal, open } = require("../lib/ballot");
const { electionStatus, resultsVisible, parseWindow } = require("../lib/election");
const { GENESIS, computeHash, verifyChain } = require("../lib/audit");
const { MemoryStore, createLimiter } = require("../lib/ratelimit");
const { securityHeaders } = require("../lib/security");
const { detectImageType } = require("../lib/images");
const { loadConfig } = require("../lib/config");

const KEY = crypto.randomBytes(32);
const HOUR = 60 * 60 * 1000;

// ----- codes -----

test("generateCode makes readable codes that differ every time", () => {
  const a = generateCode();
  assert.match(a, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.notStrictEqual(a, generateCode());
});

test("codes match whatever case, spaces or dashes the voter types", () => {
  const code = generateCode();
  assert.strictEqual(hashCode(code), hashCode(code.toLowerCase().replace(/-/g, " ")));
  assert.notStrictEqual(hashCode(code), hashCode(generateCode()));
  assert.strictEqual(normalizeCode("ab-cd ef"), "ABCDEF");
  assert.strictEqual(hashCode("").length, 64);
});

// ----- ballots -----

test("a sealed ballot hides the choice and opens with the key", () => {
  const sealed = seal("42", "e1", KEY);
  assert.ok(!sealed.includes("42"));
  assert.strictEqual(open(sealed, "e1", KEY), "42");
});

test("sealing the same choice twice gives different text", () => {
  assert.notStrictEqual(seal("1", "e1", KEY), seal("1", "e1", KEY));
});

test("a ballot fails to open with the wrong key, another election or after tampering", () => {
  const sealed = seal("1", "e1", KEY);
  assert.throws(() => open(sealed, "e1", crypto.randomBytes(32)));
  assert.throws(() => open(sealed, "e2", KEY));
  const parts = sealed.split(".");
  parts[3] = Buffer.from("9").toString("base64url");
  assert.throws(() => open(parts.join("."), "e1", KEY));
  assert.throws(() => open("garbage", "e1", KEY));
});

// ----- election rules -----

test("electionStatus follows the opening and closing time", () => {
  const e = { opensAt: new Date("2030-01-01T10:00:00Z"), closesAt: new Date("2030-01-01T12:00:00Z") };
  assert.strictEqual(electionStatus(e, new Date("2030-01-01T09:59:59Z")), "upcoming");
  assert.strictEqual(electionStatus(e, new Date("2030-01-01T10:00:00Z")), "open");
  assert.strictEqual(electionStatus(e, new Date("2030-01-01T11:59:59Z")), "open");
  assert.strictEqual(electionStatus(e, new Date("2030-01-01T12:00:00Z")), "closed");
});

test("results stay hidden until the election closes, unless set to live", () => {
  const base = { opensAt: new Date("2030-01-01T10:00:00Z"), closesAt: new Date("2030-01-01T12:00:00Z") };
  const during = new Date("2030-01-01T11:00:00Z");
  const after = new Date("2030-01-01T13:00:00Z");
  const before = new Date("2030-01-01T09:00:00Z");

  assert.strictEqual(resultsVisible({ ...base, resultsVisibility: "after_close" }, during), false);
  assert.strictEqual(resultsVisible({ ...base, resultsVisibility: "after_close" }, after), true);
  assert.strictEqual(resultsVisible({ ...base, resultsVisibility: "live" }, during), true);
  assert.strictEqual(resultsVisible({ ...base, resultsVisibility: "live" }, before), false);
});

test("parseWindow accepts a good window and explains a bad one", () => {
  const now = new Date("2030-01-01T00:00:00Z");
  const ok = parseWindow("2030-01-02T00:00:00Z", "2030-01-03T00:00:00Z", now);
  assert.strictEqual(ok.ok, true);
  assert.ok(ok.opensAt instanceof Date && ok.closesAt instanceof Date);

  assert.match(parseWindow("nope", "2030-01-03T00:00:00Z", now).message, /Opening/);
  assert.match(parseWindow("2030-01-02T00:00:00Z", undefined, now).message, /Closing/);
  assert.match(parseWindow("2030-01-03T00:00:00Z", "2030-01-02T00:00:00Z", now).message, /after the opening/);
  assert.match(parseWindow("2029-01-01T00:00:00Z", "2029-06-01T00:00:00Z", now).message, /future/);
  assert.match(parseWindow("2030-01-02T00:00:00Z", "2032-01-03T00:00:00Z", now).message, /366/);
  assert.strictEqual(parseWindow("2029-12-31T00:00:00Z", "2030-01-03T00:00:00Z", now).ok, true); // already open is fine
});

// ----- audit chain -----

function makeChain(n) {
  const entries = [];
  let prev = GENESIS;
  for (let seq = 1; seq <= n; seq++) {
    const entry = { seq, at: new Date(2030, 0, seq), actor: "root", action: "test", target: "t" + seq, details: "{}", prevHash: prev };
    entry.hash = computeHash(prev, entry);
    entries.push(entry);
    prev = entry.hash;
  }
  return entries;
}

test("an untouched audit chain verifies", () => {
  assert.deepStrictEqual(verifyChain(makeChain(5)), { ok: true, checked: 5, brokenAt: null });
  assert.strictEqual(verifyChain([]).ok, true);
});

test("changing, removing or reordering an audit entry is detected", () => {
  const edited = makeChain(5);
  edited[2].actor = "someone else";
  assert.deepStrictEqual(verifyChain(edited), { ok: false, checked: 2, brokenAt: 3 });

  const removed = makeChain(5);
  removed.splice(1, 1);
  assert.strictEqual(verifyChain(removed).ok, false);

  const swapped = makeChain(5);
  [swapped[1], swapped[2]] = [swapped[2], swapped[1]];
  assert.strictEqual(verifyChain(swapped).ok, false);
});

// ----- rate limiting -----

test("the limiter blocks after the limit, resets on success and lets keys in separately", async () => {
  const limiter = createLimiter({ store: new MemoryStore(), max: 3, windowMs: HOUR });
  for (let i = 0; i < 2; i++) await limiter.fail("a");
  assert.strictEqual(await limiter.blocked("a"), false);
  await limiter.fail("a");
  assert.strictEqual(await limiter.blocked("a"), true);
  assert.strictEqual(await limiter.blocked("b"), false);
  await limiter.reset("a");
  assert.strictEqual(await limiter.blocked("a"), false);
});

test("the limiter lets a key back in when the window has passed", async () => {
  const limiter = createLimiter({ store: new MemoryStore(), max: 1, windowMs: 20 });
  await limiter.fail("a");
  assert.strictEqual(await limiter.blocked("a"), true);
  await new Promise((r) => setTimeout(r, 40));
  assert.strictEqual(await limiter.blocked("a"), false);
});

// ----- security headers -----

function runHeaders(req) {
  const headers = {};
  securityHeaders()(req, { setHeader: (k, v) => (headers[k] = v) }, () => {});
  return headers;
}

test("security headers are set, HSTS only over HTTPS and no caching for the API", () => {
  const page = runHeaders({ secure: false, path: "/index.html" });
  assert.match(page["Content-Security-Policy"], /default-src 'self'/);
  assert.match(page["Content-Security-Policy"], /frame-ancestors 'none'/);
  assert.strictEqual(page["X-Content-Type-Options"], "nosniff");
  assert.strictEqual(page["Strict-Transport-Security"], undefined);
  assert.strictEqual(page["Cache-Control"], undefined);

  const api = runHeaders({ secure: true, path: "/api/elections" });
  assert.ok(api["Strict-Transport-Security"]);
  assert.strictEqual(api["Cache-Control"], "no-store");
});

// ----- images -----

test("detectImageType reads the real type and refuses everything else", () => {
  const pad = Buffer.alloc(16);
  assert.strictEqual(detectImageType(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pad])), "png");
  assert.strictEqual(detectImageType(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), pad])), "jpg");
  assert.strictEqual(detectImageType(Buffer.concat([Buffer.from("GIF89a"), pad])), "gif");
  assert.strictEqual(detectImageType(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP"), pad])), "webp");
  assert.strictEqual(detectImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')), null);
  assert.strictEqual(detectImageType(Buffer.from("<?php echo 1; ?>")), null);
  assert.strictEqual(detectImageType("not a buffer"), null);
});

// ----- config -----

test("loadConfig needs a 64 character BALLOT_KEY and explains how to make one", () => {
  assert.throws(() => loadConfig({}), /BALLOT_KEY must be 64 hex characters/);
  assert.throws(() => loadConfig({ BALLOT_KEY: "abc" }), /BALLOT_KEY/);
  assert.throws(() => loadConfig({ BALLOT_KEY: "a".repeat(64), PORT: "99999" }), /PORT/);
  assert.throws(() => loadConfig({ BALLOT_KEY: "a".repeat(64), SESSION_SECRET: "short" }), /SESSION_SECRET/);
});

test("loadConfig fills in defaults and reads options", () => {
  const key = crypto.randomBytes(32).toString("hex");
  const c = loadConfig({ BALLOT_KEY: key });
  assert.strictEqual(c.port, 3000);
  assert.strictEqual(c.ballotKey.length, 32);
  assert.strictEqual(c.sessionSecretGenerated, true);
  assert.strictEqual(c.allowOpenSignup, false);
  assert.strictEqual(c.trustProxy, false);

  const d = loadConfig({
    BALLOT_KEY: key,
    PORT: "8080",
    SESSION_SECRET: "x".repeat(20),
    TRUST_PROXY: "1",
    ALLOW_OPEN_SIGNUP: "true",
    ALLOWED_ORIGINS: "https://vote.example.com, https://b.example.com"
  });
  assert.strictEqual(d.port, 8080);
  assert.strictEqual(d.sessionSecretGenerated, false);
  assert.strictEqual(d.trustProxy, 1);
  assert.strictEqual(d.allowOpenSignup, true);
  assert.ok(d.allowedOrigins.includes("https://vote.example.com") && d.allowedOrigins.includes("https://b.example.com"));
});
