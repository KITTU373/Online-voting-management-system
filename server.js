// server.js (Express + MongoDB/Mongoose)
require("dotenv").config();
const crypto = require("crypto");
const path = require("path");
const express = require("express");
const cors = require("cors");
const mongoose = require("mongoose");

const { User, Election, Candidate, Vote } = require("./models");
const { safeEqual, hashPassword, verifyPassword, createToken, verifyToken } = require("./lib/auth");

const PORT = process.env.PORT || 3000;
const MONGO_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/online_voting";

// ----------------- Configuration checks -----------------

const ADMIN_KEY = process.env.ADMIN_KEY || "";
const KNOWN_WEAK_ADMIN_KEYS = ["secret123"];
if (ADMIN_KEY.length < 12 || KNOWN_WEAK_ADMIN_KEYS.includes(ADMIN_KEY)) {
  console.error(
    "ADMIN_KEY is missing or too weak. Set ADMIN_KEY in your .env file to a long random value " +
      "(at least 12 characters, not the old default). See .env.example."
  );
  process.exit(1);
}

let SESSION_SECRET = process.env.SESSION_SECRET;
if (!SESSION_SECRET) {
  SESSION_SECRET = crypto.randomBytes(32).toString("hex");
  console.warn("SESSION_SECRET is not set. Using a random one, so everyone must log in again after a restart.");
}

const allowedOrigins = [
  "http://127.0.0.1:5500",
  "http://localhost:5500",
  `http://localhost:${PORT}`,
  `http://127.0.0.1:${PORT}`,
  "null", // pages opened from file://
  ...(process.env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean)
];

// ----------------- App setup -----------------

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "10kb" }));
app.use(cors({ origin: allowedOrigins }));

// Pages, scripts and styles live in ./public. Images are also served under /static.
const publicDir = path.join(__dirname, "public");
app.use(express.static(publicDir));
app.use("/static", express.static(publicDir));

// ----------------- Helpers -----------------

const USERNAME_RE = /^[A-Za-z0-9_.-]{3,30}$/;
const FILENAME_RE = /^[\w.-]{0,100}$/;

const isText = (v) => typeof v === "string";
const fail = (res, status, message) => res.status(status).json({ success: false, message });
const serverError = (res, err) => {
  console.error(err);
  return fail(res, 500, "Server error");
};

// Basic brute-force protection for login: 10 failed tries per 15 minutes per IP and username.
const MAX_FAILED_LOGINS = 10;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const failedLogins = new Map();

function loginBlocked(key) {
  const entry = failedLogins.get(key);
  return Boolean(entry && entry.resetAt > Date.now() && entry.count >= MAX_FAILED_LOGINS);
}
function recordFailedLogin(key) {
  const now = Date.now();
  const entry = failedLogins.get(key);
  if (!entry || entry.resetAt <= now) failedLogins.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  else entry.count += 1;
}
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of failedLogins) if (entry.resetAt <= now) failedLogins.delete(key);
}, LOGIN_WINDOW_MS).unref();

// Logged-in voters send "Authorization: Bearer <token>". The username comes from the token,
// never from the request body, so nobody can vote as someone else.
function requireUser(req, res, next) {
  const header = req.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  const username = verifyToken(token, SESSION_SECRET);
  if (!username) return fail(res, 401, "Please log in again");
  req.username = username;
  next();
}

// Admin actions send the key in the "x-admin-key" header, not in the URL.
function requireAdmin(req, res, next) {
  const key = req.get("x-admin-key");
  if (!key || !safeEqual(key, ADMIN_KEY)) return fail(res, 401, "Invalid admin key");
  next();
}

async function buildResults(electionId) {
  const [candidates, agg] = await Promise.all([
    Candidate.find({ electionId }, { _id: 0, __v: 0 }).sort({ id: 1 }).lean(),
    Vote.aggregate([
      { $match: { electionId } },
      { $group: { _id: "$candidateId", count: { $sum: 1 } } }
    ])
  ]);

  const counts = {};
  candidates.forEach((c) => (counts[c.id] = 0));
  agg.forEach((a) => {
    if (counts[a._id] !== undefined) counts[a._id] = a.count;
  });

  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  const top = Math.max(0, ...Object.values(counts));
  const leaders = top > 0 ? candidates.filter((c) => counts[c.id] === top).map((c) => c.id) : [];

  return { candidates, counts, total, leaders, updatedAt: new Date().toISOString() };
}

// ----------------- Auth -----------------

app.post("/api/auth/signup", async (req, res) => {
  const { username, password } = req.body || {};
  if (!isText(username) || !isText(password)) return fail(res, 400, "Username and password required");
  if (!USERNAME_RE.test(username)) {
    return fail(res, 400, "Username must be 3-30 characters: letters, numbers, dot, dash or underscore");
  }
  if (password.length < 8 || password.length > 128) return fail(res, 400, "Password must be 8-128 characters");

  try {
    if (await User.findOne({ username })) return fail(res, 409, "Username exists");
    await User.create({ username, password: await hashPassword(password) });
    res.json({ success: true, message: "Registered" });
  } catch (err) {
    if (err.code === 11000) return fail(res, 409, "Username exists");
    serverError(res, err);
  }
});

app.post("/api/auth/login", async (req, res) => {
  const { username, password } = req.body || {};
  if (!isText(username) || !isText(password) || !username || !password) {
    return fail(res, 400, "Username and password required");
  }

  const limitKey = `${req.ip}|${username.toLowerCase()}`;
  if (loginBlocked(limitKey)) return fail(res, 429, "Too many failed attempts. Try again in 15 minutes.");

  try {
    const user = await User.findOne({ username });
    const { ok, needsRehash } = user ? await verifyPassword(password, user.password) : { ok: false };
    if (!ok) {
      recordFailedLogin(limitKey);
      return fail(res, 401, "Invalid credentials");
    }

    failedLogins.delete(limitKey);
    if (needsRehash) {
      user.password = await hashPassword(password); // upgrade an old plain text password
      await user.save();
    }

    res.json({ success: true, username: user.username, token: createToken(user.username, SESSION_SECRET) });
  } catch (err) {
    serverError(res, err);
  }
});

// ----------------- Elections & Candidates -----------------

app.get("/api/elections", async (req, res) => {
  try {
    const elections = await Election.find({}, { _id: 0, __v: 0 }).lean();
    res.json({ success: true, elections });
  } catch (err) {
    serverError(res, err);
  }
});

app.get("/api/candidates", async (req, res) => {
  const { electionId } = req.query;
  if (!isText(electionId) || !electionId) return fail(res, 400, "electionId required");
  try {
    const election = await Election.findOne({ id: electionId }).lean();
    if (!election) return fail(res, 404, "Election not found");
    const candidates = await Candidate.find({ electionId }, { _id: 0, __v: 0 }).sort({ id: 1 }).lean();
    res.json({ success: true, electionName: election.name, candidates });
  } catch (err) {
    serverError(res, err);
  }
});

// ----------------- Voting -----------------

// Cast a vote (one per election per user).
app.post("/api/vote", requireUser, async (req, res) => {
  const { electionId, candidateId } = req.body || {};
  if (!isText(electionId) || !electionId || candidateId === undefined || candidateId === null || candidateId === "") {
    return fail(res, 400, "electionId and candidateId required");
  }

  try {
    if (!(await Election.exists({ id: electionId }))) return fail(res, 404, "Election not found");
    if (!(await Candidate.exists({ electionId, id: String(candidateId) }))) {
      return fail(res, 404, "Candidate not found in election");
    }

    // The unique index on (electionId, username) blocks duplicate votes.
    await Vote.create({ electionId, username: req.username, candidateId: String(candidateId) });
    res.json({ success: true, message: "Vote recorded" });
  } catch (err) {
    if (err.code === 11000) return fail(res, 403, "You already voted in this election");
    serverError(res, err);
  }
});

// Has the logged-in user voted in this election, and for whom?
app.get("/api/vote/status", requireUser, async (req, res) => {
  const { electionId } = req.query;
  if (!isText(electionId) || !electionId) return fail(res, 400, "electionId required");
  try {
    const vote = await Vote.findOne({ electionId, username: req.username }).lean();
    res.json({ success: true, hasVoted: Boolean(vote), candidateId: vote ? vote.candidateId : null });
  } catch (err) {
    serverError(res, err);
  }
});

// ----------------- Results -----------------

// Live results for voters. Only people who have voted in this election can see them.
app.get("/api/results/user", requireUser, async (req, res) => {
  const { electionId } = req.query;
  if (!isText(electionId) || !electionId) return fail(res, 400, "electionId required");

  try {
    const election = await Election.findOne({ id: electionId }).lean();
    if (!election) return fail(res, 404, "Election not found");

    const myVote = await Vote.findOne({ electionId, username: req.username }).lean();
    if (!myVote) return fail(res, 403, "You must vote in this election to see the results");

    const results = await buildResults(electionId);
    res.json({ success: true, electionName: election.name, myCandidateId: myVote.candidateId, ...results });
  } catch (err) {
    serverError(res, err);
  }
});

// Results for the admin panel.
app.get("/api/results", requireAdmin, async (req, res) => {
  const { electionId } = req.query;
  if (!isText(electionId) || !electionId) return fail(res, 400, "electionId required");

  try {
    const election = await Election.findOne({ id: electionId }).lean();
    if (!election) return fail(res, 404, "Election not found");

    const results = await buildResults(electionId);
    res.json({ success: true, electionName: election.name, ...results });
  } catch (err) {
    serverError(res, err);
  }
});

// ----------------- Admin endpoints -----------------

app.post("/api/admin/create-election", requireAdmin, async (req, res) => {
  const { id, name } = req.body || {};
  if (!isText(id) || !isText(name) || !id.trim() || !name.trim()) return fail(res, 400, "id and name required");

  try {
    if (await Election.exists({ id: id.trim() })) return fail(res, 409, "Election id exists");
    await Election.create({ id: id.trim(), name: name.trim() });
    res.json({ success: true, message: "Election created" });
  } catch (err) {
    serverError(res, err);
  }
});

app.post("/api/admin/add-candidate", requireAdmin, async (req, res) => {
  const { electionId, candidate } = req.body || {};
  if (!isText(electionId) || !candidate || typeof candidate !== "object" || !String(candidate.id || "").trim()) {
    return fail(res, 400, "electionId and candidate.id required");
  }

  const text = (v) => (isText(v) ? v.trim().slice(0, 500) : "");
  const file = (v) => (isText(v) && FILENAME_RE.test(v.trim()) ? v.trim() : null);
  const image = file(candidate.image || "");
  const logo = file(candidate.logo || "");
  if (image === null || logo === null) {
    return fail(res, 400, "Image and logo must be plain file names such as janasena.png");
  }

  try {
    if (!(await Election.exists({ id: electionId }))) return fail(res, 404, "Election not found");

    await Candidate.create({
      electionId,
      id: String(candidate.id).trim(),
      name: text(candidate.name),
      party: text(candidate.party),
      description: text(candidate.description),
      image,
      logo
    });
    res.json({ success: true, message: "Candidate added" });
  } catch (err) {
    if (err.code === 11000) return fail(res, 409, "Candidate id exists");
    serverError(res, err);
  }
});

// Delete a candidate. Refused once votes exist, so an admin cannot erase votes.
app.post("/api/admin/delete-candidate", requireAdmin, async (req, res) => {
  const { electionId, candidateId } = req.body || {};
  if (!isText(electionId) || candidateId === undefined || candidateId === null) {
    return fail(res, 400, "electionId and candidateId required");
  }

  try {
    if (await Vote.exists({ electionId, candidateId: String(candidateId) })) {
      return fail(res, 409, "This candidate already has votes and cannot be removed");
    }
    const removed = await Candidate.findOneAndDelete({ electionId, id: String(candidateId) });
    if (!removed) return fail(res, 404, "Candidate not found");
    res.json({ success: true, message: "Candidate removed" });
  } catch (err) {
    serverError(res, err);
  }
});

// ----------------- Errors -----------------

app.use("/api", (req, res) => fail(res, 404, "Not found"));

app.use((err, req, res, next) => {
  if (err && err.type === "entity.parse.failed") return fail(res, 400, "Invalid JSON");
  console.error(err);
  fail(res, 500, "Server error");
});

// ----------------- Start server -----------------

async function start() {
  console.log("Connecting to MongoDB...");
  try {
    await mongoose.connect(MONGO_URI);
    console.log("MongoDB connected");
  } catch (err) {
    console.error("MongoDB connection failed:", err.message);
    process.exit(1);
  }

  app.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`);
  });
}

start();
