// End-to-end tests of the API against a real MongoDB.
// They only run when MONGO_URI_TEST is set (GitHub Actions does this). The database is wiped,
// so its name must contain "test".
//   MONGO_URI_TEST=mongodb://127.0.0.1:27017/voting_test npm test
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const URI = process.env.MONGO_URI_TEST;
const skip = !URI ? "set MONGO_URI_TEST to run the API tests" : false;
if (URI && !/test/i.test(URI)) throw new Error("MONGO_URI_TEST must point to a database whose name contains 'test'");

const HOUR = 60 * 60 * 1000;
const ADMIN_PASSWORD = "admin-password-123";
const iso = (ms) => new Date(Date.now() + ms).toISOString();

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);

test("API", { skip }, async (t) => {
  const mongoose = require("mongoose");
  const M = require("../models");
  const { createApp } = require("../app");
  const { loadConfig } = require("../lib/config");
  const { MemoryStore } = require("../lib/ratelimit");
  const { hashPassword } = require("../lib/auth");

  const uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), "voting-uploads-"));
  const config = loadConfig({
    BALLOT_KEY: crypto.randomBytes(32).toString("hex"),
    SESSION_SECRET: crypto.randomBytes(16).toString("hex"),
    UPLOADS_DIR: uploadsDir,
    MONGO_URI: URI
  });

  await mongoose.connect(URI);
  await mongoose.connection.dropDatabase();
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

  const server = createApp(config, { limiterStore: new MemoryStore() }).listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
    fs.rmSync(uploadsDir, { recursive: true, force: true });
  });

  async function call(method, url, { token, body, headers } = {}) {
    const res = await fetch(base + url, {
      method,
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    let json = null;
    try {
      json = await res.json();
    } catch {}
    return { status: res.status, body: json, headers: res.headers };
  }
  const get = (url, token) => call("GET", url, { token });
  const post = (url, body, token) => call("POST", url, { body, token });

  await M.Admin.create({ username: "root", password: await hashPassword(ADMIN_PASSWORD), role: "superadmin" });
  const login = await post("/api/admin/login", { username: "root", password: ADMIN_PASSWORD });
  const admin = login.body.token;

  let codes = {};
  const voterToken = {};

  await t.test("security headers are set on pages and API answers", async () => {
    const r = await get("/api/health");
    assert.match(r.headers.get("content-security-policy"), /default-src 'self'/);
    assert.strictEqual(r.headers.get("x-content-type-options"), "nosniff");
    assert.strictEqual(r.headers.get("cache-control"), "no-store");
  });

  await t.test("admin login works and admin routes need a token", async () => {
    assert.strictEqual(login.status, 200);
    assert.strictEqual(login.body.role, "superadmin");
    assert.strictEqual((await get("/api/admin/elections")).status, 401);
    assert.strictEqual((await get("/api/admin/elections", "garbage")).status, 401);
    assert.strictEqual((await get("/api/admin/me", admin)).body.username, "root");
    assert.strictEqual((await post("/api/admin/login", { username: "root", password: "wrong" })).status, 401);
  });

  await t.test("login refuses objects instead of text (NoSQL injection)", async () => {
    assert.strictEqual((await post("/api/auth/login", { username: { $ne: null }, password: { $ne: null } })).status, 400);
    assert.strictEqual((await post("/api/admin/login", { username: { $ne: null }, password: { $ne: null } })).status, 400);
  });

  await t.test("elections need valid times and ids", async () => {
    const good = { id: "e1", name: "Class captain", opensAt: iso(HOUR), closesAt: iso(2 * HOUR) };
    assert.strictEqual((await post("/api/admin/create-election", { ...good, id: "bad id!" }, admin)).status, 400);
    assert.strictEqual((await post("/api/admin/create-election", { ...good, closesAt: iso(-HOUR) }, admin)).status, 400);
    assert.strictEqual((await post("/api/admin/create-election", { ...good, opensAt: iso(3 * HOUR) }, admin)).status, 400);
    assert.strictEqual((await post("/api/admin/create-election", { ...good, access: "everyone" }, admin)).status, 400);
    assert.strictEqual((await post("/api/admin/create-election", good, admin)).status, 200);
    assert.strictEqual((await post("/api/admin/create-election", good, admin)).status, 409);
  });

  await t.test("candidates can be added and removed before opening, and the election needs two to open", async () => {
    const add = (id, extra = {}) =>
      post("/api/admin/add-candidate", { electionId: "e1", candidate: { id, name: "Candidate " + id, party: "P" + id, ...extra } }, admin);

    assert.strictEqual((await post("/api/admin/open-election", { electionId: "e1" }, admin)).status, 409);
    assert.strictEqual((await add("a", { image: "../../etc/passwd" })).status, 400);
    assert.strictEqual((await add("a", { image: "ok.png" })).status, 200);
    assert.strictEqual((await add("a")).status, 409);
    assert.strictEqual((await add("tmp")).status, 200);
    assert.strictEqual((await post("/api/admin/delete-candidate", { electionId: "e1", candidateId: "tmp" }, admin)).status, 200);
    assert.strictEqual((await add("b")).status, 200);
  });

  await t.test("voter list import gives one-time codes and lists no codes afterwards", async () => {
    const r = await post(
      "/api/admin/voters/import",
      { electionId: "e1", voters: [{ voterId: "s1", name: "Asha" }, { voterId: "s2", name: "Ravi" }, { voterId: "s3" }, { voterId: "s1" }, { voterId: "bad id" }] },
      admin
    );
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.created.length, 3);
    assert.deepStrictEqual(r.body.invalid, ["bad id"]);
    r.body.created.forEach((c) => (codes[c.voterId] = c.code));

    const again = await post("/api/admin/voters/import", { electionId: "e1", voters: [{ voterId: "s1" }] }, admin);
    assert.strictEqual(again.body.created.length, 0);
    assert.strictEqual(again.body.alreadyListed, 1);

    const list = await get("/api/admin/voters?electionId=e1", admin);
    assert.strictEqual(list.body.voters.length, 3);
    assert.ok(!JSON.stringify(list.body).includes(codes.s1));
    const stored = await M.Eligibility.findOne({ voterId: "s1" }).lean();
    assert.ok(!JSON.stringify(stored).includes(codes.s1.replace(/-/g, "")));
  });

  await t.test("signup needs a valid voter ID and code, and a code works once", async () => {
    const signup = (extra) => post("/api/auth/signup", { username: "asha", password: "password-1", ...extra });

    assert.strictEqual((await signup({})).status, 400);
    assert.strictEqual((await signup({ voterId: "s1", code: "AAAA-AAAA-AAAA" })).status, 400);
    assert.strictEqual((await signup({ voterId: "s2", code: codes.s1 })).status, 400); // code of another voter
    assert.strictEqual((await signup({ voterId: "s1", code: codes.s1.toLowerCase().replace(/-/g, " ") })).status, 200);
    assert.strictEqual((await post("/api/auth/signup", { username: "ravi", password: "password-2", voterId: "s1", code: codes.s1 })).status, 400);
    assert.strictEqual((await post("/api/auth/signup", { username: "ravi", password: "short", voterId: "s2", code: codes.s2 })).status, 400);
    assert.strictEqual((await post("/api/auth/signup", { username: "ravi", password: "password-2", voterId: "s2", code: codes.s2 })).status, 200);
  });

  await t.test("a registered voter can log in; nobody else can vote before opening", async () => {
    for (const [name, pass] of [["asha", "password-1"], ["ravi", "password-2"]]) {
      const r = await post("/api/auth/login", { username: name, password: pass });
      assert.strictEqual(r.status, 200);
      voterToken[name] = r.body.token;
    }
    assert.strictEqual((await post("/api/vote", { electionId: "e1", candidateId: "a" })).status, 401);
    assert.strictEqual((await post("/api/vote", { electionId: "e1", candidateId: "a" }, voterToken.asha)).status, 403); // upcoming
    assert.strictEqual((await get("/api/results?electionId=e1")).status, 403);
    const elections = await get("/api/elections");
    assert.strictEqual(elections.body.elections[0].status, "upcoming");
  });

  await t.test("the admin can open the election", async () => {
    assert.strictEqual((await post("/api/admin/open-election", { electionId: "e1" }, admin)).status, 200);
    assert.strictEqual((await get("/api/elections")).body.elections[0].status, "open");
    assert.strictEqual((await post("/api/admin/add-candidate", { electionId: "e1", candidate: { id: "late" } }, admin)).status, 409);
    assert.strictEqual((await post("/api/admin/update-election", { id: "e1", name: "x" }, admin)).status, 409);
  });

  let receipt;
  await t.test("voting: roll check, valid candidate, one vote only, receipt", async () => {
    // a user with an account who is not on the list
    await M.User.create({ username: "outsider", password: await hashPassword("password-3") });
    const out = (await post("/api/auth/login", { username: "outsider", password: "password-3" })).body.token;
    assert.strictEqual((await post("/api/vote", { electionId: "e1", candidateId: "a" }, out)).status, 403);

    assert.strictEqual((await post("/api/vote", { electionId: "e1", candidateId: "zzz" }, voterToken.asha)).status, 404);
    assert.strictEqual((await post("/api/vote", { electionId: "e1", candidateId: { $ne: 1 } }, voterToken.asha)).status, 400);

    const status = await get("/api/vote/status?electionId=e1", voterToken.asha);
    assert.deepStrictEqual([status.body.eligible, status.body.hasVoted], [true, false]);

    const ok = await post("/api/vote", { electionId: "e1", candidateId: "a" }, voterToken.asha);
    assert.strictEqual(ok.status, 200);
    receipt = ok.body.receipt;
    assert.match(receipt, /^[0-9a-f-]{36}$/);

    assert.strictEqual((await post("/api/vote", { electionId: "e1", candidateId: "b" }, voterToken.asha)).status, 403);
    assert.strictEqual((await post("/api/vote", { electionId: "e1", candidateId: "a" }, voterToken.ravi)).status, 200);
    assert.strictEqual((await get("/api/vote/status?electionId=e1", voterToken.asha)).body.hasVoted, true);
  });

  await t.test("a receipt proves the ballot is stored without showing the choice", async () => {
    const r = await get("/api/receipt/" + receipt);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.counted, true);
    assert.ok(!JSON.stringify(r.body).includes('"a"'));
    assert.strictEqual((await get("/api/receipt/" + crypto.randomUUID())).status, 404);
    assert.strictEqual((await get("/api/receipt/not-a-uuid")).status, 400);
  });

  await t.test("the ballot is secret: no username next to a choice, and the choice is encrypted", async () => {
    const ballots = await mongoose.connection.db.collection("ballots").find({}).toArray();
    const records = await mongoose.connection.db.collection("voterecords").find({}).toArray();
    assert.strictEqual(ballots.length, 2);
    assert.strictEqual(records.length, 2);
    for (const b of ballots) {
      assert.deepStrictEqual(Object.keys(b).sort(), ["__v", "_id", "electionId", "sealed"].filter((k) => k in b).sort());
      assert.ok(!JSON.stringify(b).includes("asha") && !JSON.stringify(b).includes("ravi"));
      assert.ok(!b.sealed.endsWith(".YQ")); // "a" in base64url is YQ: the choice is not stored in the clear
    }
    for (const r of records) assert.ok(!("candidateId" in r) && !("sealed" in r));
  });

  await t.test("results stay hidden while voting is open, but the admin can see the count", async () => {
    assert.strictEqual((await get("/api/results?electionId=e1")).status, 403);
    const r = await get("/api/admin/results?electionId=e1", admin);
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.body.counts, { a: 2, b: 0 });
    assert.strictEqual(r.body.turnout, 2);
    assert.strictEqual(r.body.voters, 3);
    assert.strictEqual((await get("/api/admin/results?electionId=e1")).status, 401);
  });

  await t.test("voter status shows on the list, without anyone's choice", async () => {
    const list = (await get("/api/admin/voters?electionId=e1", admin)).body.voters;
    const by = Object.fromEntries(list.map((v) => [v.voterId, v]));
    assert.deepStrictEqual([by.s1.registered, by.s1.voted, by.s3.registered, by.s3.voted], [true, true, false, false]);
    assert.ok(!JSON.stringify(list).includes("candidate"));
  });

  await t.test("closing the election shows the results to everyone and ends voting", async () => {
    assert.strictEqual((await post("/api/admin/close-election", { electionId: "e1" }, admin)).status, 200);
    const r = await get("/api/results?electionId=e1");
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.body.counts, { a: 2, b: 0 });
    assert.deepStrictEqual(r.body.leaders, ["a"]);
    assert.strictEqual(r.body.total, 2);
    assert.strictEqual((await post("/api/vote", { electionId: "e1", candidateId: "a" }, voterToken.asha)).status, 403);
    assert.strictEqual((await post("/api/admin/delete-election", { electionId: "e1" }, admin)).status, 409); // has votes
  });

  await t.test("a tampered ballot is not counted", async () => {
    const ballot = await M.Ballot.findById(receipt);
    ballot.sealed = ballot.sealed.slice(0, -2) + "AA";
    await ballot.save();
    const r = await get("/api/admin/results?electionId=e1", admin);
    assert.deepStrictEqual(r.body.counts, { a: 1, b: 0 });
    assert.strictEqual(r.body.invalid, 1);
  });

  await t.test("logout cancels the token", async () => {
    assert.strictEqual((await get("/api/vote/status?electionId=e1", voterToken.ravi)).status, 200);
    assert.strictEqual((await post("/api/auth/logout", {}, voterToken.ravi)).status, 200);
    assert.strictEqual((await get("/api/vote/status?electionId=e1", voterToken.ravi)).status, 401);
  });

  await t.test("password reset: admin issues a code, it works once and logs out old sessions", async () => {
    assert.strictEqual((await post("/api/admin/reset-code", { username: "asha" })).status, 401);
    assert.strictEqual((await post("/api/admin/reset-code", { username: "nobody" }, admin)).status, 404);
    const issued = await post("/api/admin/reset-code", { username: "asha" }, admin);
    assert.strictEqual(issued.status, 200);

    const reset = (code, newPassword = "new-password-9") => post("/api/auth/reset-password", { username: "asha", code, newPassword });
    assert.strictEqual((await reset("AAAA-AAAA-AAAA")).status, 400);
    assert.strictEqual((await reset(issued.body.code, "short")).status, 400);
    assert.strictEqual((await reset(issued.body.code)).status, 200);
    assert.strictEqual((await reset(issued.body.code)).status, 400); // used up

    assert.strictEqual((await get("/api/vote/status?electionId=e1", voterToken.asha)).status, 401);
    assert.strictEqual((await post("/api/auth/login", { username: "asha", password: "password-1" })).status, 401);
    assert.strictEqual((await post("/api/auth/login", { username: "asha", password: "new-password-9" })).status, 200);
  });

  await t.test("an open election with live results works for any account", async () => {
    await post(
      "/api/admin/create-election",
      { id: "e2", name: "Open poll", opensAt: iso(-HOUR), closesAt: iso(HOUR), access: "open", resultsVisibility: "live" },
      admin
    );
    // candidates cannot be added after opening, so create it upcoming first and open it
    await post("/api/admin/delete-election", { electionId: "e2" }, admin);
    await post(
      "/api/admin/create-election",
      { id: "e2", name: "Open poll", opensAt: iso(HOUR), closesAt: iso(2 * HOUR), access: "open", resultsVisibility: "live" },
      admin
    );
    for (const id of ["x", "y"]) await post("/api/admin/add-candidate", { electionId: "e2", candidate: { id, name: id } }, admin);
    await post("/api/admin/open-election", { electionId: "e2" }, admin);

    const token = (await post("/api/auth/login", { username: "outsider", password: "password-3" })).body.token;
    assert.strictEqual((await post("/api/vote", { electionId: "e2", candidateId: "x" }, token)).status, 200);
    const r = await get("/api/results?electionId=e2");
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.body.counts, { x: 1, y: 0 });
  });

  await t.test("claiming a second election with a new code", async () => {
    await post("/api/admin/create-election", { id: "e3", name: "Second", opensAt: iso(HOUR), closesAt: iso(2 * HOUR) }, admin);
    const imported = await post("/api/admin/voters/import", { electionId: "e3", voters: [{ voterId: "s1" }] }, admin);
    const code = imported.body.created[0].code;
    const token = (await post("/api/auth/login", { username: "asha", password: "new-password-9" })).body.token;

    assert.strictEqual((await post("/api/auth/claim", { voterId: "s1", code: "AAAA-AAAA-AAAA" }, token)).status, 400);
    assert.strictEqual((await post("/api/auth/claim", { voterId: "s1", code }, token)).status, 200);
    assert.strictEqual((await get("/api/vote/status?electionId=e3", token)).body.eligible, true);
    assert.strictEqual((await post("/api/admin/voters/remove", { electionId: "e3", voterId: "s1" }, admin)).status, 404); // registered
  });

  await t.test("images: real images are saved, other files are refused", async () => {
    const ok = await post("/api/admin/upload-image", { data: "data:image/png;base64," + PNG.toString("base64") }, admin);
    assert.strictEqual(ok.status, 200);
    assert.match(ok.body.file, /^uploads\/[0-9a-f]{24}\.png$/);
    const served = await fetch(base + "/static/" + ok.body.file);
    assert.strictEqual(served.status, 200);

    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString("base64");
    assert.strictEqual((await post("/api/admin/upload-image", { data: svg }, admin)).status, 400);
    assert.strictEqual((await post("/api/admin/upload-image", { data: PNG.toString("base64") })).status, 401);
    const big = Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]).toString("base64");
    assert.strictEqual((await post("/api/admin/upload-image", { data: big }, admin)).status, 413);
  });

  await t.test("only a super admin can add admins, and admin passwords need 12 characters", async () => {
    assert.strictEqual((await post("/api/admin/admins", { username: "mod1", password: "short" }, admin)).status, 400);
    assert.strictEqual((await post("/api/admin/admins", { username: "mod1", password: "moderator-pass-1" }, admin)).status, 200);
    const mod = (await post("/api/admin/login", { username: "mod1", password: "moderator-pass-1" })).body.token;
    assert.strictEqual((await get("/api/admin/elections", mod)).status, 200);
    assert.strictEqual((await post("/api/admin/admins", { username: "mod2", password: "moderator-pass-2" }, mod)).status, 403);
  });

  await t.test("the audit log records admin actions and its chain verifies", async () => {
    const log = await get("/api/admin/audit", admin);
    const actions = log.body.entries.map((e) => e.action);
    for (const a of ["admin.login", "election.create", "election.open", "election.close", "voters.import", "candidate.add", "image.upload", "admin.create"]) {
      assert.ok(actions.includes(a), "missing " + a);
    }
    assert.ok(!actions.some((a) => a === "vote" || a.startsWith("vote.") || a.startsWith("ballot")), "votes must not be logged");
    const verified = await get("/api/admin/audit/verify", admin);
    assert.strictEqual(verified.body.ok, true);
    assert.ok(verified.body.checked >= 10);
  });

  await t.test("editing the audit log is detected", async () => {
    await mongoose.connection.db.collection("auditlogs").updateOne({ seq: 3 }, { $set: { actor: "someone else" } });
    const verified = await get("/api/admin/audit/verify", admin);
    assert.strictEqual(verified.body.ok, false);
    assert.strictEqual(verified.body.brokenAt, 3);
  });

  await t.test("too many wrong passwords are blocked", async () => {
    for (let i = 0; i < 10; i++) await post("/api/auth/login", { username: "ravi", password: "wrong-" + i });
    assert.strictEqual((await post("/api/auth/login", { username: "ravi", password: "password-2" })).status, 429);
  });

  await t.test("unknown API paths and bad JSON give clean errors", async () => {
    assert.strictEqual((await get("/api/nope")).status, 404);
    const res = await fetch(base + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{oops" });
    assert.strictEqual(res.status, 400);
  });
});
