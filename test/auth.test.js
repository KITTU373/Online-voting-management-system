// Run with: npm test   (uses Node's built-in test runner, no extra packages)
const test = require("node:test");
const assert = require("node:assert");
const { hashPassword, verifyPassword, isHashed, createToken, verifyToken, safeEqual } = require("../lib/auth");

test("hashPassword stores a salted hash, not the password", async () => {
  const a = await hashPassword("correct horse battery");
  const b = await hashPassword("correct horse battery");
  assert.ok(isHashed(a));
  assert.ok(!a.includes("correct horse battery"));
  assert.notStrictEqual(a, b); // different salt each time
});

test("verifyPassword accepts the right password and rejects the wrong one", async () => {
  const stored = await hashPassword("s3cret-pass");
  assert.deepStrictEqual(await verifyPassword("s3cret-pass", stored), { ok: true, needsRehash: false });
  assert.strictEqual((await verifyPassword("wrong-pass", stored)).ok, false);
});

test("verifyPassword accepts an old plain text password once and asks for a rehash", async () => {
  assert.deepStrictEqual(await verifyPassword("12", "12"), { ok: true, needsRehash: true });
  assert.strictEqual((await verifyPassword("13", "12")).ok, false);
});

test("verifyPassword rejects non-string input", async () => {
  assert.strictEqual((await verifyPassword({ $ne: null }, "12")).ok, false);
  assert.strictEqual((await verifyPassword("12", undefined)).ok, false);
});

test("tokens round trip and carry the user, role and token version", () => {
  const token = createToken({ sub: "asha", role: "voter", tv: 3 }, "test-secret");
  assert.deepStrictEqual(verifyToken(token, "test-secret"), { sub: "asha", role: "voter", tv: 3 });
});

test("tokens are rejected with the wrong secret, a changed payload or after expiry", () => {
  const token = createToken({ sub: "asha", role: "voter", tv: 0 }, "test-secret");
  assert.strictEqual(verifyToken(token, "other-secret"), null);

  // a payload that says admin, signed with another key, glued to a real signature
  const forged = createToken({ sub: "asha", role: "admin", tv: 0 }, "other-secret").split(".")[0] + "." + token.split(".")[1];
  assert.strictEqual(verifyToken(forged, "test-secret"), null);

  assert.strictEqual(verifyToken(createToken({ sub: "asha", role: "voter", tv: 0 }, "test-secret", -1000), "test-secret"), null);
  assert.strictEqual(verifyToken("not-a-token", "test-secret"), null);
  assert.strictEqual(verifyToken(undefined, "test-secret"), null);
});

test("safeEqual compares strings", () => {
  assert.ok(safeEqual("abc", "abc"));
  assert.ok(!safeEqual("abc", "abd"));
  assert.ok(!safeEqual("abc", "abcd"));
});
