// server.js (MongoDB + Mongoose version)
require("dotenv").config();
const express = require("express");
const cors = require("cors");
const mongoose = require("mongoose");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_KEY = process.env.ADMIN_KEY || "secret123";
const MONGO_URI = process.env.MONGO_URI || "mongodb://localhost:27017/online_voting";

app.use(express.json());
app.use(cors({
  origin: ["http://127.0.0.1:5500", "http://localhost:5500", "null"],
  credentials: true
}));

// serve static files (images) placed in ./public
app.use("/static", express.static(path.join(__dirname, "public")));

console.log("Trying to connect to MongoDB using:", MONGO_URI);

mongoose.connect(MONGO_URI)
  .then(() => {
    console.log("🔥 MongoDB connected successfully!");
  })
  .catch((err) => {
    console.log("❌ MongoDB connection FAILED");
    console.error(err);
  });

const { Schema } = mongoose;

const UserSchema = new Schema({
  username: { type: String, required: true, unique: true },
  password: { type: String, required: true }
});
const User = mongoose.model("User", UserSchema);

const ElectionSchema = new Schema({
  id: { type: String, required: true, unique: true }, // your custom id
  name: { type: String, required: true }
});
const Election = mongoose.model("Election", ElectionSchema);

const CandidateSchema = new Schema({
  electionId: { type: String, required: true }, // matches Election.id
  id: { type: String, required: true }, // candidate id unique within election
  name: String,
  party: String,
  description: String,
  image: String, // filename in public/images
  logo: String   // filename in public/images
});
CandidateSchema.index({ electionId: 1, id: 1 }, { unique: true });
const Candidate = mongoose.model("Candidate", CandidateSchema);

const VoteSchema = new Schema({
  electionId: { type: String, required: true },
  username: { type: String, required: true },
  candidateId: { type: String, required: true },
  createdAt: { type: Date, default: Date.now }
});
VoteSchema.index({ electionId: 1, username: 1 }, { unique: true }); // one vote per user per election
const Vote = mongoose.model("Vote", VoteSchema);

// ----------------- Auth -----------------

// Signup
app.post("/api/auth/signup", async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) return res.status(400).json({ success:false, message:"Username and password required" });
  try {
    const exists = await User.findOne({ username });
    if (exists) return res.status(409).json({ success:false, message:"Username exists" });
    const user = new User({ username, password });
    await user.save();
    res.json({ success:true, message:"Registered" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success:false, message:"Server error" });
  }
});

// Login
app.post("/api/auth/login", async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) return res.status(400).json({ success:false, message:"Username and password required" });
  try {
    const user = await User.findOne({ username, password });
    if (!user) return res.status(401).json({ success:false, message:"Invalid credentials" });
    res.json({ success:true, username: user.username });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success:false, message:"Server error" });
  }
});

// ----------------- Elections & Candidates -----------------

// GET all elections

// list elections
app.get("/api/elections", async (req, res) => {
  try {
    const elections = await Election.find({}, { _id:0, __v:0 }).lean();
    res.json({ success:true, elections });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success:false, message:"Server error" });
  }
});

// list candidates for an election
app.get("/api/candidates", async (req, res) => {
  const { electionId } = req.query;
  if (!electionId) return res.status(400).json({ success:false, message:"electionId required" });
  try {
    const election = await Election.findOne({ id: electionId }).lean();
    if (!election) return res.status(404).json({ success:false, message:"Election not found" });
    const candidates = await Candidate.find({ electionId }).sort({ id: 1 }).lean();
    res.json({ success:true, electionName: election.name, candidates });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success:false, message:"Server error" });
  }
});

// ----------------- Voting -----------------

// cast vote (one per election per user)
app.post("/api/vote", async (req, res) => {
  const { username, electionId, candidateId } = req.body;
  if (!username || !electionId || !candidateId) return res.status(400).json({ success:false, message:"username, electionId, candidateId required" });
  try {
    // check election exists
    const election = await Election.findOne({ id: electionId });
    if (!election) return res.status(404).json({ success:false, message:"Election not found" });

    // check candidate exists in election
    const candidate = await Candidate.findOne({ electionId, id: String(candidateId) });
    if (!candidate) return res.status(404).json({ success:false, message:"Candidate not found in election" });

    // attempt to create vote (unique index prevents duplicates)
    const vote = new Vote({ electionId, username, candidateId: String(candidateId) });
    await vote.save();
    res.json({ success:true, message:"Vote recorded" });
  } catch (err) {
    if (err.code === 11000) { // duplicate key (user already voted)
      return res.status(403).json({ success:false, message:"You already voted in this election" });
    }
    console.error(err);
    res.status(500).json({ success:false, message:"Server error" });
  }
});

// ----------------- Results -----------------

// ADMIN: results (admin-only)
app.get("/api/results", async (req, res) => {
  const { adminKey, electionId } = req.query;
  if (!adminKey || adminKey !== ADMIN_KEY) return res.status(401).json({ success:false, message:"Admin key required" });
  if (!electionId) return res.status(400).json({ success:false, message:"electionId required" });

  try {
    const election = await Election.findOne({ id: electionId }).lean();
    if (!election) return res.status(404).json({ success:false, message:"Election not found" });

    // aggregate votes per candidate
    const agg = await Vote.aggregate([
      { $match: { electionId: electionId } },
      { $group: { _id: "$candidateId", count: { $sum: 1 } } }
    ]);

    // build counts map
    const counts = {};
    const candidates = await Candidate.find({ electionId }).lean();
    candidates.forEach(c => counts[c.id] = 0);
    agg.forEach(a => { if (counts[a._id] !== undefined) counts[a._id] = a.count; });

    res.json({ success:true, electionName: election.name, candidates, counts });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success:false, message:"Server error" });
  }
});

// USER: results if user has voted
app.get("/api/results/user", async (req, res) => {
  const { username, electionId } = req.query;
  if (!username || !electionId) return res.status(400).json({ success:false, message:"username and electionId required" });

  try {
    const election = await Election.findOne({ id: electionId }).lean();
    if (!election) return res.status(404).json({ success:false, message:"Election not found" });

    const userVote = await Vote.findOne({ electionId, username }).lean();
    if (!userVote) return res.status(403).json({ success:false, message:"You must vote in this election to see the results" });

    // aggregate counts same as admin
    const agg = await Vote.aggregate([
      { $match: { electionId: electionId } },
      { $group: { _id: "$candidateId", count: { $sum: 1 } } }
    ]);
    const counts = {};
    const candidates = await Candidate.find({ electionId }).lean();
    candidates.forEach(c => counts[c.id] = 0);
    agg.forEach(a => { if (counts[a._id] !== undefined) counts[a._id] = a.count; });

    res.json({ success:true, electionName: election.name, candidates, counts });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success:false, message:"Server error" });
  }
});

// ----------------- Admin endpoints -----------------

// create election (admin only)
app.post("/api/admin/create-election", async (req, res) => {
  const { adminKey, id, name } = req.body;
  if (adminKey !== ADMIN_KEY) return res.status(401).json({ success:false, message:"Invalid admin key" });
  if (!id || !name) return res.status(400).json({ success:false, message:"id and name required" });
  try {
    const exists = await Election.findOne({ id });
    if (exists) return res.status(409).json({ success:false, message:"Election id exists" });
    const e = new Election({ id, name });
    await e.save();
    res.json({ success:true, message:"Election created" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success:false, message:"Server error" });
  }
});

// add candidate (admin only)
app.post("/api/admin/add-candidate", async (req, res) => {
  const { adminKey, electionId, candidate } = req.body;
  if (adminKey !== ADMIN_KEY) return res.status(401).json({ success:false, message:"Invalid admin key" });
  if (!electionId || !candidate || !candidate.id) return res.status(400).json({ success:false, message:"electionId and candidate.id required" });

  try {
    const election = await Election.findOne({ id: electionId });
    if (!election) return res.status(404).json({ success:false, message:"Election not found" });

    const c = new Candidate({
      electionId,
      id: String(candidate.id),
      name: candidate.name || "",
      party: candidate.party || "",
      description: candidate.description || "",
      image: candidate.image || "",
      logo: candidate.logo || ""
    });
    await c.save();
    res.json({ success:true, message:"Candidate added" });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ success:false, message:"Candidate id exists" });
    console.error(err);
    res.status(500).json({ success:false, message:"Server error" });
  }
});

// delete candidate (admin only)
app.post("/api/admin/delete-candidate", async (req, res) => {
  const { adminKey, electionId, candidateId } = req.body;
  if (adminKey !== ADMIN_KEY) return res.status(401).json({ success:false, message:"Invalid admin key" });
  try {
    const removed = await Candidate.findOneAndDelete({ electionId, id: String(candidateId) });
    if (!removed) return res.status(404).json({ success:false, message:"Candidate not found" });
    // optional: remove votes for that candidate
    await Vote.deleteMany({ electionId, candidateId: String(candidateId) });
    res.json({ success:true, message:"Candidate removed" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success:false, message:"Server error" });
  }
});

app.post("/login", async (req, res) => {
    const { username, password } = req.body;

    try {
        const user = await User.findOne({ username, password });

        if (!user) {
            return res.json({ success: false, message: "Invalid credentials" });
        }

        res.json({ success: true, user });
    } catch (err) {
        console.error(err);
        res.json({ success: false, message: "Server error" });
    }
});
 
app.get("/api/results/:electionId", async (req, res) => {
    const electionId = req.params.electionId;

    const votes = await Vote.aggregate([
        { $match: { electionId } },
        { $group: { _id: "$candidateId", totalVotes: { $sum: 1 } } },
        { $sort: { totalVotes: -1 } }
    ]);

    const winner = votes.length > 0 ? votes[0] : null;

    res.json({ success: true, votes, winner });
});


// ----------------- Start server -----------------
app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
