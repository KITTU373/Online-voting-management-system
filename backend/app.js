// app.js
// Builds the Express app. server.js connects to MongoDB and starts it; the tests start it too.
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const express = require("express");
const cors = require("cors");

const M = require("./models");
const { safeEqual, hashPassword, verifyPassword, createToken, verifyToken } = require("./lib/auth");
const { generateCode, hashCode } = require("./lib/codes");
const { seal, open } = require("./lib/ballot");
const { VISIBILITY, ACCESS, electionStatus, resultsVisible, parseWindow } = require("./lib/election");
const { verifyChain, appendAudit } = require("./lib/audit");
const { MongoStore, createLimiter } = require("./lib/ratelimit");
const { securityHeaders } = require("./lib/security");
const { detectImageType } = require("./lib/images");

const USERNAME_RE = /^[A-Za-z0-9_.-]{3,30}$/;
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/; // election and candidate ids
const VOTER_ID_RE = /^[A-Za-z0-9_.@+-]{1,80}$/;
const IMAGE_RE = /^(uploads\/)?[A-Za-z0-9_][\w.-]{0,99}$/; // a file in src/images or in the uploads folder
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const VOTER_TOKEN_MS = 2 * 60 * 60 * 1000;
const ADMIN_TOKEN_MS = 60 * 60 * 1000;
const RESET_CODE_MS = 60 * 60 * 1000;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_VOTERS_PER_IMPORT = 500;

const isText = (v) => typeof v === "string";
const text = (v, max) => (isText(v) ? v.trim().slice(0, max) : "");
const fail = (res, status, message) => res.status(status).json({ success: false, message });

function createApp(config, { limiterStore } = {}) {
  const app = express();
  app.disable("x-powered-by");
  if (config.trustProxy) app.set("trust proxy", config.trustProxy);

  fs.mkdirSync(config.uploadsDir, { recursive: true });

  // Failed-attempt limiters. Counts live in MongoDB so a restart does not clear them.
  const store = limiterStore || new MongoStore(M.LoginAttempt);
  const voterLoginLimiter = createLimiter({ store, max: 10, windowMs: WINDOW_MS });
  const adminLoginLimiter = createLimiter({ store, max: 5, windowMs: WINDOW_MS });
  const codeLimiter = createLimiter({ store, max: 15, windowMs: WINDOW_MS });

  // Checking a password for an account that does not exist takes as long as for one that does.
  const dummyHash = hashPassword("not-a-real-password");

  // ----------------- Middleware -----------------

  app.use(securityHeaders());
  app.use(cors({ origin: config.allowedOrigins }));

  const publicDir = path.join(__dirname, "..", "src");
  app.use(express.static(publicDir));
  app.use("/static", express.static(publicDir));
  app.use("/static/uploads", express.static(config.uploadsDir, { index: false, dotfiles: "deny" }));

  const bearer = (req) => {
    const header = req.get("authorization") || "";
    return header.startsWith("Bearer ") ? header.slice(7) : "";
  };

  // Logged-in voters send "Authorization: Bearer <token>". The username comes from the token,
  // never from the request body, so nobody can vote as someone else.
  async function requireUser(req, res, next) {
    const claims = verifyToken(bearer(req), config.sessionSecret);
    if (!claims || claims.role !== "voter") return fail(res, 401, "Please log in again");
    const user = await M.User.findOne({ username: claims.sub }).lean();
    if (!user || (user.tokenVersion || 0) !== claims.tv) return fail(res, 401, "Please log in again");
    req.user = user;
    next();
  }

  const requireAdmin = (superadminOnly = false) =>
    async function requireAdminMiddleware(req, res, next) {
      const claims = verifyToken(bearer(req), config.sessionSecret);
      if (!claims || claims.role !== "admin") return fail(res, 401, "Please log in as an admin");
      const admin = await M.Admin.findOne({ username: claims.sub }).lean();
      if (!admin || (admin.tokenVersion || 0) !== claims.tv) return fail(res, 401, "Please log in as an admin");
      if (superadminOnly && admin.role !== "superadmin") return fail(res, 403, "Only a super admin can do this");
      req.admin = admin;
      next();
    };

  const audit = (req, action, target = "", details = {}) =>
    appendAudit(M.AuditLog, { actor: req.admin.username, action, target, details });

  // ----------------- Helpers -----------------

  function publicElection(e, now = new Date()) {
    return {
      id: e.id,
      name: e.name,
      description: e.description || "",
      opensAt: e.opensAt,
      closesAt: e.closesAt,
      status: electionStatus(e, now),
      resultsVisible: resultsVisible(e, now),
      resultsVisibility: e.resultsVisibility,
      access: e.access
    };
  }

  // Count the ballots of one election. Ballots are opened one at a time and only counted.
  async function tally(electionId) {
    const candidates = await M.Candidate.find({ electionId }, { _id: 0, __v: 0 }).sort({ id: 1 }).lean();
    const counts = Object.create(null);
    candidates.forEach((c) => (counts[c.id] = 0));

    let invalid = 0;
    for await (const ballot of M.Ballot.find({ electionId }).select({ sealed: 1 }).lean().cursor()) {
      try {
        const candidateId = open(ballot.sealed, electionId, config.ballotKey);
        if (candidateId in counts) counts[candidateId] += 1;
        else invalid += 1;
      } catch {
        invalid += 1;
      }
    }

    const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
    const top = Math.max(0, ...Object.values(counts));
    const leaders = top > 0 ? candidates.filter((c) => counts[c.id] === top).map((c) => c.id) : [];
    return { candidates, counts: { ...counts }, total, leaders, invalid };
  }

  const voterToken = (user) =>
    createToken({ sub: user.username, role: "voter", tv: user.tokenVersion || 0 }, config.sessionSecret, VOTER_TOKEN_MS);
  const adminToken = (admin) =>
    createToken({ sub: admin.username, role: "admin", tv: admin.tokenVersion || 0 }, config.sessionSecret, ADMIN_TOKEN_MS);

  const passwordProblem = (password, min) => {
    if (!isText(password) || password.length < min || password.length > 128) {
      return `Password must be ${min}-128 characters`;
    }
    return null;
  };

  // ----------------- Uploads (own body limit, so it is registered before the small JSON parser) -----------------

  // The admin check comes first, so strangers cannot make the server read a large body.
  app.post("/api/admin/upload-image", requireAdmin(), express.json({ limit: "3mb" }), async (req, res) => {
    const { data } = req.body || {};
    if (!isText(data) || !data) return fail(res, 400, "Image data required");

    const base64 = data.replace(/^data:[^;]+;base64,/, "");
    const buffer = Buffer.from(base64, "base64");
    if (buffer.length === 0) return fail(res, 400, "Image data required");
    if (buffer.length > MAX_IMAGE_BYTES) return fail(res, 413, "Image must be 2 MB or smaller");

    const type = detectImageType(buffer);
    if (!type) return fail(res, 400, "Only PNG, JPEG, GIF or WebP images are allowed");

    const name = crypto.randomBytes(12).toString("hex") + "." + type;
    await fs.promises.writeFile(path.join(config.uploadsDir, name), buffer, { flag: "wx" });
    await audit(req, "image.upload", name, { bytes: buffer.length });
    res.json({ success: true, file: "uploads/" + name });
  });

  app.use(express.json({ limit: "10kb" }));

  // ----------------- Health -----------------

  app.get("/api/health", (req, res) => res.json({ success: true }));

  // ----------------- Voter accounts -----------------

  // Sign up with the voter ID and one-time code from the election's voter list.
  app.post("/api/auth/signup", async (req, res) => {
    const { username, password, voterId, code } = req.body || {};
    if (!isText(username) || !isText(password)) return fail(res, 400, "Username and password required");
    if (!USERNAME_RE.test(username)) {
      return fail(res, 400, "Username must be 3-30 characters: letters, numbers, dot, dash or underscore");
    }
    const problem = passwordProblem(password, 8);
    if (problem) return fail(res, 400, problem);

    const hasCode = isText(code) && code.trim() !== "";
    if (!hasCode && !config.allowOpenSignup) return fail(res, 400, "Voter ID and registration code required");
    if (hasCode && (!isText(voterId) || !VOTER_ID_RE.test(voterId.trim()))) return fail(res, 400, "Voter ID required");

    const limitKey = `code|${req.ip}`;
    if (hasCode && (await codeLimiter.blocked(limitKey))) {
      return fail(res, 429, "Too many wrong codes. Try again in 15 minutes.");
    }

    let eligibility = null;
    if (hasCode) {
      eligibility = await M.Eligibility.findOne({ voterId: voterId.trim(), codeHash: hashCode(code), claimedBy: null }).lean();
      if (!eligibility) {
        await codeLimiter.fail(limitKey);
        return fail(res, 400, "Invalid voter ID or registration code");
      }
    }

    if (await M.User.exists({ username })) return fail(res, 409, "Username exists");
    try {
      await M.User.create({ username, password: await hashPassword(password) });
    } catch (err) {
      if (err.code === 11000) return fail(res, 409, "Username exists");
      throw err;
    }

    if (eligibility) {
      // Claim the code. If someone else used it a moment ago, undo the account.
      const claimed = await M.Eligibility.findOneAndUpdate(
        { _id: eligibility._id, claimedBy: null },
        { $set: { claimedBy: username, claimedAt: new Date() } },
        { returnDocument: "after" }
      );
      if (!claimed) {
        await M.User.deleteOne({ username });
        return fail(res, 409, "This registration code was just used");
      }
    }

    res.json({ success: true, message: "Registered" });
  });

  app.post("/api/auth/login", async (req, res) => {
    const { username, password } = req.body || {};
    if (!isText(username) || !isText(password) || !username || !password) {
      return fail(res, 400, "Username and password required");
    }

    const limitKey = `login|${req.ip}|${username.toLowerCase()}`;
    if (await voterLoginLimiter.blocked(limitKey)) {
      return fail(res, 429, "Too many failed attempts. Try again in 15 minutes.");
    }

    const user = await M.User.findOne({ username });
    const { ok, needsRehash } = user
      ? await verifyPassword(password, user.password)
      : await verifyPassword(password, await dummyHash).then(() => ({ ok: false, needsRehash: false }));
    if (!ok) {
      await voterLoginLimiter.fail(limitKey);
      return fail(res, 401, "Invalid credentials");
    }

    await voterLoginLimiter.reset(limitKey);
    if (needsRehash) {
      user.password = await hashPassword(password); // upgrade an old plain text password
      await user.save();
    }

    res.json({ success: true, username: user.username, token: voterToken(user) });
  });

  // Logging out cancels every token this account has.
  app.post("/api/auth/logout", requireUser, async (req, res) => {
    await M.User.updateOne({ _id: req.user._id }, { $inc: { tokenVersion: 1 } });
    res.json({ success: true });
  });

  // Add another election to an existing account with a new registration code.
  app.post("/api/auth/claim", requireUser, async (req, res) => {
    const { voterId, code } = req.body || {};
    if (!isText(voterId) || !VOTER_ID_RE.test(voterId.trim()) || !isText(code) || !code.trim()) {
      return fail(res, 400, "Voter ID and registration code required");
    }

    const limitKey = `code|${req.ip}`;
    if (await codeLimiter.blocked(limitKey)) return fail(res, 429, "Too many wrong codes. Try again in 15 minutes.");

    const eligibility = await M.Eligibility.findOne({ voterId: voterId.trim(), codeHash: hashCode(code), claimedBy: null }).lean();
    if (!eligibility) {
      await codeLimiter.fail(limitKey);
      return fail(res, 400, "Invalid voter ID or registration code");
    }

    const election = await M.Election.findOne({ id: eligibility.electionId }).lean();
    if (!election || electionStatus(election) === "closed") return fail(res, 403, "That election has closed");

    try {
      const claimed = await M.Eligibility.findOneAndUpdate(
        { _id: eligibility._id, claimedBy: null },
        { $set: { claimedBy: req.user.username, claimedAt: new Date() } },
        { returnDocument: "after" }
      );
      if (!claimed) return fail(res, 409, "This registration code was just used");
    } catch (err) {
      if (err.code === 11000) return fail(res, 409, "You are already on the voter list for that election");
      throw err;
    }
    res.json({ success: true, electionId: election.id, electionName: election.name });
  });

  // Reset a forgotten password with a code from an admin.
  app.post("/api/auth/reset-password", async (req, res) => {
    const { username, code, newPassword } = req.body || {};
    if (!isText(username) || !isText(code) || !code.trim()) return fail(res, 400, "Username and reset code required");
    const problem = passwordProblem(newPassword, 8);
    if (problem) return fail(res, 400, problem);

    const limitKey = `reset|${req.ip}|${username.toLowerCase()}`;
    if (await codeLimiter.blocked(limitKey)) return fail(res, 429, "Too many wrong codes. Try again in 15 minutes.");

    const user = await M.User.findOne({ username });
    const valid =
      user && user.resetCodeHash && user.resetExpires > new Date() && safeEqual(hashCode(code), user.resetCodeHash);
    if (!valid) {
      await codeLimiter.fail(limitKey);
      return fail(res, 400, "Invalid or expired reset code");
    }

    user.password = await hashPassword(newPassword);
    user.resetCodeHash = null;
    user.resetExpires = null;
    user.tokenVersion = (user.tokenVersion || 0) + 1; // logs out every old session
    await user.save();
    res.json({ success: true, message: "Password changed" });
  });

  // ----------------- Elections & candidates -----------------

  app.get("/api/elections", async (req, res) => {
    const now = new Date();
    const elections = await M.Election.find({}).sort({ opensAt: -1 }).lean();
    res.json({ success: true, now: now.toISOString(), elections: elections.map((e) => publicElection(e, now)) });
  });

  app.get("/api/candidates", async (req, res) => {
    const { electionId } = req.query;
    if (!isText(electionId) || !electionId) return fail(res, 400, "electionId required");
    const election = await M.Election.findOne({ id: electionId }).lean();
    if (!election) return fail(res, 404, "Election not found");
    const candidates = await M.Candidate.find({ electionId }, { _id: 0, __v: 0 }).sort({ id: 1 }).lean();
    res.json({ success: true, electionName: election.name, election: publicElection(election), candidates });
  });

  // ----------------- Voting -----------------

  app.post("/api/vote", requireUser, async (req, res) => {
    const { electionId, candidateId } = req.body || {};
    if (!isText(electionId) || !electionId || !isText(candidateId) || !candidateId) {
      return fail(res, 400, "electionId and candidateId required");
    }

    const election = await M.Election.findOne({ id: electionId }).lean();
    if (!election) return fail(res, 404, "Election not found");

    const status = electionStatus(election);
    if (status === "upcoming") return fail(res, 403, "Voting has not opened yet");
    if (status === "closed") return fail(res, 403, "Voting is closed");

    if (election.access === "roll" && !(await M.Eligibility.exists({ electionId, claimedBy: req.user.username }))) {
      return fail(res, 403, "You are not on the voter list for this election");
    }
    if (!(await M.Candidate.exists({ electionId, id: candidateId }))) return fail(res, 404, "Candidate not found in election");

    // Step 1: note that this user has voted. The unique index blocks a second vote.
    try {
      await M.VoteRecord.create({ electionId, username: req.user.username });
    } catch (err) {
      if (err.code === 11000) return fail(res, 403, "You already voted in this election");
      throw err;
    }

    // Step 2: store the sealed choice, which cannot be matched back to the user.
    const receipt = crypto.randomUUID();
    try {
      await M.Ballot.create({ _id: receipt, electionId, sealed: seal(candidateId, electionId, config.ballotKey) });
    } catch (err) {
      await M.VoteRecord.deleteOne({ electionId, username: req.user.username }); // let the voter try again
      throw err;
    }

    res.json({ success: true, message: "Vote recorded", receipt });
  });

  // Can this user vote, and have they already?
  app.get("/api/vote/status", requireUser, async (req, res) => {
    const { electionId } = req.query;
    if (!isText(electionId) || !electionId) return fail(res, 400, "electionId required");
    const election = await M.Election.findOne({ id: electionId }).lean();
    if (!election) return fail(res, 404, "Election not found");

    const [voted, onList] = await Promise.all([
      M.VoteRecord.exists({ electionId, username: req.user.username }),
      election.access === "open" ? true : M.Eligibility.exists({ electionId, claimedBy: req.user.username })
    ]);
    res.json({ success: true, status: electionStatus(election), hasVoted: Boolean(voted), eligible: Boolean(onList) });
  });

  // Anyone holding a receipt can check that their ballot was stored. It shows nothing about the choice.
  app.get("/api/receipt/:id", async (req, res) => {
    if (!UUID_RE.test(req.params.id)) return fail(res, 400, "That is not a receipt code");
    const ballot = await M.Ballot.findById(req.params.id).lean();
    if (!ballot) return fail(res, 404, "Receipt not found");
    const election = await M.Election.findOne({ id: ballot.electionId }).lean();
    res.json({ success: true, counted: true, electionId: ballot.electionId, electionName: election ? election.name : "" });
  });

  // ----------------- Results -----------------

  app.get("/api/results", async (req, res) => {
    const { electionId } = req.query;
    if (!isText(electionId) || !electionId) return fail(res, 400, "electionId required");
    const election = await M.Election.findOne({ id: electionId }).lean();
    if (!election) return fail(res, 404, "Election not found");

    if (!resultsVisible(election)) {
      return fail(
        res,
        403,
        electionStatus(election) === "upcoming" ? "Voting has not started yet" : "Results are hidden until the election closes"
      );
    }

    const { candidates, counts, total, leaders } = await tally(electionId);
    res.json({
      success: true,
      electionName: election.name,
      status: electionStatus(election),
      candidates,
      counts,
      total,
      leaders,
      updatedAt: new Date().toISOString()
    });
  });

  // ----------------- Admin: accounts -----------------

  app.post("/api/admin/login", async (req, res) => {
    const { username, password } = req.body || {};
    if (!isText(username) || !isText(password) || !username || !password) {
      return fail(res, 400, "Username and password required");
    }

    const limitKey = `admin|${req.ip}|${username.toLowerCase()}`;
    if (await adminLoginLimiter.blocked(limitKey)) {
      return fail(res, 429, "Too many failed attempts. Try again in 15 minutes.");
    }

    const admin = await M.Admin.findOne({ username });
    const { ok } = admin
      ? await verifyPassword(password, admin.password)
      : await verifyPassword(password, await dummyHash).then(() => ({ ok: false }));
    if (!ok) {
      await adminLoginLimiter.fail(limitKey);
      // Only real admin accounts are written to the log, so strangers cannot fill it with junk.
      if (admin) await appendAudit(M.AuditLog, { actor: admin.username, action: "admin.login_failed", details: { ip: req.ip } });
      return fail(res, 401, "Invalid credentials");
    }

    await adminLoginLimiter.reset(limitKey);
    await appendAudit(M.AuditLog, { actor: admin.username, action: "admin.login", details: { ip: req.ip } });
    res.json({ success: true, username: admin.username, role: admin.role, token: adminToken(admin) });
  });

  app.post("/api/admin/logout", requireAdmin(), async (req, res) => {
    await M.Admin.updateOne({ _id: req.admin._id }, { $inc: { tokenVersion: 1 } });
    await audit(req, "admin.logout");
    res.json({ success: true });
  });

  app.get("/api/admin/me", requireAdmin(), (req, res) => {
    res.json({ success: true, username: req.admin.username, role: req.admin.role });
  });

  app.post("/api/admin/change-password", requireAdmin(), async (req, res) => {
    const { currentPassword, newPassword } = req.body || {};
    if (!isText(currentPassword)) return fail(res, 400, "Current password required");
    const problem = passwordProblem(newPassword, 12);
    if (problem) return fail(res, 400, problem);

    const admin = await M.Admin.findById(req.admin._id);
    if (!(await verifyPassword(currentPassword, admin.password)).ok) return fail(res, 401, "Current password is wrong");

    admin.password = await hashPassword(newPassword);
    admin.tokenVersion = (admin.tokenVersion || 0) + 1;
    await admin.save();
    await audit(req, "admin.change_password");
    res.json({ success: true, token: adminToken(admin) });
  });

  app.post("/api/admin/admins", requireAdmin(true), async (req, res) => {
    const { username, password, role } = req.body || {};
    if (!isText(username) || !USERNAME_RE.test(username)) {
      return fail(res, 400, "Username must be 3-30 characters: letters, numbers, dot, dash or underscore");
    }
    const problem = passwordProblem(password, 12);
    if (problem) return fail(res, 400, problem);
    const newRole = role === undefined ? "admin" : role;
    if (!["admin", "superadmin"].includes(newRole)) return fail(res, 400, "Role must be admin or superadmin");

    try {
      await M.Admin.create({ username, password: await hashPassword(password), role: newRole });
    } catch (err) {
      if (err.code === 11000) return fail(res, 409, "Admin username exists");
      throw err;
    }
    await audit(req, "admin.create", username, { role: newRole });
    res.json({ success: true, message: "Admin created" });
  });

  // Give a voter a one-time code to choose a new password. The code is shown once.
  app.post("/api/admin/reset-code", requireAdmin(), async (req, res) => {
    const { username } = req.body || {};
    if (!isText(username) || !username) return fail(res, 400, "username required");
    const user = await M.User.findOne({ username });
    if (!user) return fail(res, 404, "User not found");

    const code = generateCode();
    user.resetCodeHash = hashCode(code);
    user.resetExpires = new Date(Date.now() + RESET_CODE_MS);
    await user.save();
    await audit(req, "voter.reset_code", username);
    res.json({ success: true, code, expiresAt: user.resetExpires });
  });

  // ----------------- Admin: elections -----------------

  app.get("/api/admin/elections", requireAdmin(), async (req, res) => {
    const now = new Date();
    const elections = await M.Election.find({}).sort({ opensAt: -1 }).lean();
    const rows = await Promise.all(
      elections.map(async (e) => {
        const [candidates, voters, claimed, ballots] = await Promise.all([
          M.Candidate.countDocuments({ electionId: e.id }),
          M.Eligibility.countDocuments({ electionId: e.id }),
          M.Eligibility.countDocuments({ electionId: e.id, claimedBy: { $ne: null } }),
          M.Ballot.countDocuments({ electionId: e.id })
        ]);
        return { ...publicElection(e, now), candidates, voters, registered: claimed, ballots };
      })
    );
    res.json({ success: true, elections: rows });
  });

  function readElectionFields(body) {
    const resultsVisibility = body.resultsVisibility === undefined ? "after_close" : body.resultsVisibility;
    const access = body.access === undefined ? "roll" : body.access;
    if (!VISIBILITY.includes(resultsVisibility)) return { error: "resultsVisibility must be after_close or live" };
    if (!ACCESS.includes(access)) return { error: "access must be roll or open" };
    return { resultsVisibility, access };
  }

  app.post("/api/admin/create-election", requireAdmin(), async (req, res) => {
    const body = req.body || {};
    const id = text(body.id, 40);
    const name = text(body.name, 120);
    if (!ID_RE.test(id)) return fail(res, 400, "Election id must be 1-40 letters, numbers, dash or underscore");
    if (!name) return fail(res, 400, "Election name required");

    const window = parseWindow(body.opensAt, body.closesAt);
    if (!window.ok) return fail(res, 400, window.message);
    const fields = readElectionFields(body);
    if (fields.error) return fail(res, 400, fields.error);

    try {
      await M.Election.create({
        id,
        name,
        description: text(body.description, 500),
        opensAt: window.opensAt,
        closesAt: window.closesAt,
        resultsVisibility: fields.resultsVisibility,
        access: fields.access,
        createdBy: req.admin.username
      });
    } catch (err) {
      if (err.code === 11000) return fail(res, 409, "Election id exists");
      throw err;
    }
    await audit(req, "election.create", id, { name, opensAt: window.opensAt, closesAt: window.closesAt, ...fields });
    res.json({ success: true, message: "Election created" });
  });

  // Elections can be edited only before they open.
  app.post("/api/admin/update-election", requireAdmin(), async (req, res) => {
    const body = req.body || {};
    if (!isText(body.id)) return fail(res, 400, "id required");
    const election = await M.Election.findOne({ id: body.id });
    if (!election) return fail(res, 404, "Election not found");
    if (electionStatus(election) !== "upcoming") return fail(res, 409, "An election cannot be edited once it has opened");

    const window = parseWindow(body.opensAt ?? election.opensAt.toISOString(), body.closesAt ?? election.closesAt.toISOString());
    if (!window.ok) return fail(res, 400, window.message);
    const fields = readElectionFields({
      resultsVisibility: body.resultsVisibility ?? election.resultsVisibility,
      access: body.access ?? election.access
    });
    if (fields.error) return fail(res, 400, fields.error);

    const name = body.name === undefined ? election.name : text(body.name, 120);
    if (!name) return fail(res, 400, "Election name required");

    election.name = name;
    if (body.description !== undefined) election.description = text(body.description, 500);
    election.opensAt = window.opensAt;
    election.closesAt = window.closesAt;
    election.resultsVisibility = fields.resultsVisibility;
    election.access = fields.access;
    await election.save();
    await audit(req, "election.update", election.id, { name, ...fields });
    res.json({ success: true, message: "Election updated" });
  });

  // Start an election now. It needs at least two candidates.
  app.post("/api/admin/open-election", requireAdmin(), async (req, res) => {
    const { electionId } = req.body || {};
    if (!isText(electionId)) return fail(res, 400, "electionId required");
    const election = await M.Election.findOne({ id: electionId });
    if (!election) return fail(res, 404, "Election not found");
    if (electionStatus(election) !== "upcoming") return fail(res, 409, "This election has already opened");
    if ((await M.Candidate.countDocuments({ electionId })) < 2) return fail(res, 409, "Add at least two candidates first");

    election.opensAt = new Date();
    if (election.closesAt <= election.opensAt) return fail(res, 409, "The closing time has passed. Edit the election first.");
    await election.save();
    await audit(req, "election.open", electionId);
    res.json({ success: true, message: "Election opened" });
  });

  // End an election now.
  app.post("/api/admin/close-election", requireAdmin(), async (req, res) => {
    const { electionId } = req.body || {};
    if (!isText(electionId)) return fail(res, 400, "electionId required");
    const election = await M.Election.findOne({ id: electionId });
    if (!election) return fail(res, 404, "Election not found");
    if (electionStatus(election) !== "open") return fail(res, 409, "Only an open election can be closed");

    election.closesAt = new Date();
    await election.save();
    await audit(req, "election.close", electionId);
    res.json({ success: true, message: "Election closed" });
  });

  // An election that has votes can never be deleted.
  app.post("/api/admin/delete-election", requireAdmin(), async (req, res) => {
    const { electionId } = req.body || {};
    if (!isText(electionId)) return fail(res, 400, "electionId required");
    const election = await M.Election.findOne({ id: electionId }).lean();
    if (!election) return fail(res, 404, "Election not found");

    const [records, ballots] = await Promise.all([
      M.VoteRecord.exists({ electionId }),
      M.Ballot.exists({ electionId })
    ]);
    if (records || ballots) return fail(res, 409, "This election already has votes and cannot be deleted");

    await Promise.all([
      M.Candidate.deleteMany({ electionId }),
      M.Eligibility.deleteMany({ electionId }),
      M.Election.deleteOne({ id: electionId })
    ]);
    await audit(req, "election.delete", electionId, { name: election.name });
    res.json({ success: true, message: "Election deleted" });
  });

  // ----------------- Admin: candidates (only before the election opens) -----------------

  app.post("/api/admin/add-candidate", requireAdmin(), async (req, res) => {
    const { electionId, candidate } = req.body || {};
    if (!isText(electionId) || !candidate || typeof candidate !== "object") {
      return fail(res, 400, "electionId and candidate required");
    }
    const id = text(candidate.id === undefined ? "" : String(candidate.id), 40);
    if (!ID_RE.test(id)) return fail(res, 400, "Candidate id must be 1-40 letters, numbers, dash or underscore");

    const file = (v) => {
      const name = isText(v) ? v.trim() : "";
      return name === "" || IMAGE_RE.test(name) ? name : null;
    };
    const image = file(candidate.image);
    const logo = file(candidate.logo);
    if (image === null || logo === null) {
      return fail(res, 400, "Image and logo must be a file name such as janasena.png, or an uploaded file");
    }

    const election = await M.Election.findOne({ id: electionId }).lean();
    if (!election) return fail(res, 404, "Election not found");
    if (electionStatus(election) !== "upcoming") return fail(res, 409, "Candidates cannot be changed once voting has opened");

    try {
      await M.Candidate.create({
        electionId,
        id,
        name: text(candidate.name, 120),
        party: text(candidate.party, 120),
        description: text(candidate.description, 500),
        image,
        logo
      });
    } catch (err) {
      if (err.code === 11000) return fail(res, 409, "Candidate id exists");
      throw err;
    }
    await audit(req, "candidate.add", `${electionId}/${id}`, { name: text(candidate.name, 120) });
    res.json({ success: true, message: "Candidate added" });
  });

  app.post("/api/admin/delete-candidate", requireAdmin(), async (req, res) => {
    const { electionId, candidateId } = req.body || {};
    if (!isText(electionId) || !isText(candidateId)) return fail(res, 400, "electionId and candidateId required");

    const election = await M.Election.findOne({ id: electionId }).lean();
    if (!election) return fail(res, 404, "Election not found");
    if (electionStatus(election) !== "upcoming") return fail(res, 409, "Candidates cannot be changed once voting has opened");

    const removed = await M.Candidate.findOneAndDelete({ electionId, id: candidateId });
    if (!removed) return fail(res, 404, "Candidate not found");
    await audit(req, "candidate.delete", `${electionId}/${candidateId}`);
    res.json({ success: true, message: "Candidate removed" });
  });

  // ----------------- Admin: voter list -----------------

  // Add voters and get a one-time code for each. The codes are shown only in this answer.
  app.post("/api/admin/voters/import", requireAdmin(), async (req, res) => {
    const { electionId, voters } = req.body || {};
    if (!isText(electionId)) return fail(res, 400, "electionId required");
    if (!Array.isArray(voters) || voters.length === 0 || voters.length > MAX_VOTERS_PER_IMPORT) {
      return fail(res, 400, `Send 1-${MAX_VOTERS_PER_IMPORT} voters at a time`);
    }

    const election = await M.Election.findOne({ id: electionId }).lean();
    if (!election) return fail(res, 404, "Election not found");
    if (electionStatus(election) === "closed") return fail(res, 409, "This election has closed");

    const wanted = new Map();
    const invalid = [];
    for (const item of voters) {
      const voterId = text(isText(item) ? item : item && item.voterId, 80);
      const name = text(item && typeof item === "object" ? item.name : "", 100);
      if (!VOTER_ID_RE.test(voterId)) {
        invalid.push(voterId || "(empty)");
      } else if (!wanted.has(voterId)) {
        wanted.set(voterId, name);
      }
    }

    const existing = new Set(
      (await M.Eligibility.find({ electionId, voterId: { $in: [...wanted.keys()] } }, { voterId: 1 }).lean()).map((v) => v.voterId)
    );

    const created = [];
    const docs = [];
    for (const [voterId, name] of wanted) {
      if (existing.has(voterId)) continue;
      const code = generateCode();
      docs.push({ electionId, voterId, name, codeHash: hashCode(code) });
      created.push({ voterId, name, code });
    }
    if (docs.length) await M.Eligibility.insertMany(docs, { ordered: false });

    const skipped = wanted.size - created.length;
    await audit(req, "voters.import", electionId, { added: created.length, alreadyListed: skipped, invalid: invalid.length });
    res.json({ success: true, created, alreadyListed: skipped, invalid });
  });

  app.get("/api/admin/voters", requireAdmin(), async (req, res) => {
    const { electionId } = req.query;
    if (!isText(electionId) || !electionId) return fail(res, 400, "electionId required");

    const rows = await M.Eligibility.find({ electionId }).sort({ voterId: 1 }).lean();
    const voted = new Set(
      (await M.VoteRecord.find({ electionId }, { username: 1 }).lean()).map((v) => v.username)
    );
    res.json({
      success: true,
      voters: rows.map((r) => ({
        voterId: r.voterId,
        name: r.name,
        registered: Boolean(r.claimedBy),
        voted: Boolean(r.claimedBy && voted.has(r.claimedBy))
      }))
    });
  });

  // New code for a voter who lost theirs (only before they register).
  app.post("/api/admin/voters/reissue-code", requireAdmin(), async (req, res) => {
    const { electionId, voterId } = req.body || {};
    if (!isText(electionId) || !isText(voterId)) return fail(res, 400, "electionId and voterId required");

    const code = generateCode();
    const updated = await M.Eligibility.findOneAndUpdate(
      { electionId, voterId, claimedBy: null },
      { $set: { codeHash: hashCode(code) } }
    );
    if (!updated) return fail(res, 404, "No unregistered voter with that ID in this election");
    await audit(req, "voters.reissue_code", `${electionId}/${voterId}`);
    res.json({ success: true, code });
  });

  app.post("/api/admin/voters/remove", requireAdmin(), async (req, res) => {
    const { electionId, voterId } = req.body || {};
    if (!isText(electionId) || !isText(voterId)) return fail(res, 400, "electionId and voterId required");

    const removed = await M.Eligibility.findOneAndDelete({ electionId, voterId, claimedBy: null });
    if (!removed) return fail(res, 404, "No unregistered voter with that ID in this election");
    await audit(req, "voters.remove", `${electionId}/${voterId}`);
    res.json({ success: true, message: "Voter removed" });
  });

  // ----------------- Admin: results and audit log -----------------

  app.get("/api/admin/results", requireAdmin(), async (req, res) => {
    const { electionId } = req.query;
    if (!isText(electionId) || !electionId) return fail(res, 400, "electionId required");
    const election = await M.Election.findOne({ id: electionId }).lean();
    if (!election) return fail(res, 404, "Election not found");

    const results = await tally(electionId);
    const [voters, turnout] = await Promise.all([
      M.Eligibility.countDocuments({ electionId }),
      M.VoteRecord.countDocuments({ electionId })
    ]);
    res.json({
      success: true,
      electionName: election.name,
      status: electionStatus(election),
      ...results,
      voters,
      turnout,
      updatedAt: new Date().toISOString()
    });
  });

  app.get("/api/admin/audit", requireAdmin(), async (req, res) => {
    const entries = await M.AuditLog.find({}, { _id: 0, __v: 0 }).sort({ seq: -1 }).limit(200).lean();
    res.json({ success: true, entries });
  });

  // Walk the whole log and check that no entry was changed or removed.
  app.get("/api/admin/audit/verify", requireAdmin(), async (req, res) => {
    const entries = await M.AuditLog.find({}, { _id: 0, __v: 0 }).sort({ seq: 1 }).lean();
    res.json({ success: true, ...verifyChain(entries) });
  });

  // ----------------- Errors -----------------

  app.use("/api", (req, res) => fail(res, 404, "Not found"));

  app.use((err, req, res, next) => {
    if (err && err.type === "entity.parse.failed") return fail(res, 400, "Invalid JSON");
    if (err && err.type === "entity.too.large") return fail(res, 413, "Request too large");
    console.error(err);
    fail(res, 500, "Server error");
  });

  return app;
}

module.exports = { createApp };
