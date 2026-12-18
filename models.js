// models.js
// Mongoose models shared by the server and the seed script.
const mongoose = require("mongoose");
const { Schema } = mongoose;

const UserSchema = new Schema({
  username: { type: String, required: true, unique: true },
  password: { type: String, required: true } // scrypt hash, see lib/auth.js
});

const ElectionSchema = new Schema({
  id: { type: String, required: true, unique: true }, // custom id
  name: { type: String, required: true }
});

const CandidateSchema = new Schema({
  electionId: { type: String, required: true }, // matches Election.id
  id: { type: String, required: true }, // candidate id, unique within an election
  name: String,
  party: String,
  description: String,
  image: String, // filename in public/images
  logo: String // filename in public/images
});
CandidateSchema.index({ electionId: 1, id: 1 }, { unique: true });

const VoteSchema = new Schema({
  electionId: { type: String, required: true },
  username: { type: String, required: true },
  candidateId: { type: String, required: true },
  createdAt: { type: Date, default: Date.now }
});
VoteSchema.index({ electionId: 1, username: 1 }, { unique: true }); // one vote per user per election

module.exports = {
  User: mongoose.model("User", UserSchema),
  Election: mongoose.model("Election", ElectionSchema),
  Candidate: mongoose.model("Candidate", CandidateSchema),
  Vote: mongoose.model("Vote", VoteSchema)
};
