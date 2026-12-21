// models.js
// Mongoose models shared by the server, the seed script and the helper scripts.
const mongoose = require("mongoose");
const { Schema } = mongoose;

const UserSchema = new Schema({
  username: { type: String, required: true, unique: true },
  password: { type: String, required: true }, // scrypt hash, see lib/auth.js
  tokenVersion: { type: Number, default: 0 }, // raised on logout and password change
  resetCodeHash: { type: String, default: null }, // set when an admin issues a password reset code
  resetExpires: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now }
});

const AdminSchema = new Schema({
  username: { type: String, required: true, unique: true },
  password: { type: String, required: true },
  role: { type: String, enum: ["admin", "superadmin"], default: "admin" },
  tokenVersion: { type: Number, default: 0 },
  createdAt: { type: Date, default: Date.now }
});

const ElectionSchema = new Schema({
  id: { type: String, required: true, unique: true }, // custom id
  name: { type: String, required: true },
  description: { type: String, default: "" },
  opensAt: { type: Date, required: true },
  closesAt: { type: Date, required: true },
  // after_close: results appear when voting ends. live: results appear while voting is open.
  resultsVisibility: { type: String, enum: ["after_close", "live"], default: "after_close" },
  // roll: only voters on the voter list can vote. open: any logged-in user can vote.
  access: { type: String, enum: ["roll", "open"], default: "roll" },
  createdBy: { type: String, default: "" },
  createdAt: { type: Date, default: Date.now }
});

const CandidateSchema = new Schema({
  electionId: { type: String, required: true }, // matches Election.id
  id: { type: String, required: true }, // candidate id, unique within an election
  name: String,
  party: String,
  description: String,
  image: String, // file name in public/images, or uploads/<name> for an uploaded file
  logo: String
});
CandidateSchema.index({ electionId: 1, id: 1 }, { unique: true });

// The voter list. Each row is one person allowed to vote in one election.
// The voter gets a one-time code. Only the hash of the code is stored.
const EligibilitySchema = new Schema({
  electionId: { type: String, required: true },
  voterId: { type: String, required: true }, // roll number, email or any id the admin uses
  name: { type: String, default: "" },
  codeHash: { type: String, required: true },
  claimedBy: { type: String, default: null }, // username of the account that used the code
  claimedAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now }
});
EligibilitySchema.index({ electionId: 1, voterId: 1 }, { unique: true });
EligibilitySchema.index({ codeHash: 1 }, { unique: true });
// An account can be on the list of an election only once.
EligibilitySchema.index(
  { electionId: 1, claimedBy: 1 },
  { unique: true, partialFilterExpression: { claimedBy: { $type: "string" } } }
);

// Says that a user has voted. It never says for whom.
const VoteRecordSchema = new Schema({
  electionId: { type: String, required: true },
  username: { type: String, required: true },
  createdAt: { type: Date, default: Date.now }
});
VoteRecordSchema.index({ electionId: 1, username: 1 }, { unique: true }); // one vote per user per election

// A sealed choice. It has no username and no timestamp, and its id is random,
// so it cannot be matched with a VoteRecord.
const BallotSchema = new Schema({
  _id: { type: String, required: true }, // random receipt id
  electionId: { type: String, required: true, index: true },
  sealed: { type: String, required: true }
});

const AuditLogSchema = new Schema({
  seq: { type: Number, required: true, unique: true },
  at: { type: Date, required: true },
  actor: { type: String, required: true },
  action: { type: String, required: true },
  target: { type: String, default: "" },
  details: { type: String, default: "{}" }, // JSON text, kept exactly as hashed
  prevHash: { type: String, required: true },
  hash: { type: String, required: true }
});

const LoginAttemptSchema = new Schema({
  key: { type: String, required: true, unique: true },
  count: { type: Number, default: 0 },
  resetAt: { type: Date, required: true },
  expireAt: { type: Date, required: true }
});
LoginAttemptSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 }); // MongoDB deletes old rows

module.exports = {
  User: mongoose.model("User", UserSchema),
  Admin: mongoose.model("Admin", AdminSchema),
  Election: mongoose.model("Election", ElectionSchema),
  Candidate: mongoose.model("Candidate", CandidateSchema),
  Eligibility: mongoose.model("Eligibility", EligibilitySchema),
  VoteRecord: mongoose.model("VoteRecord", VoteRecordSchema),
  Ballot: mongoose.model("Ballot", BallotSchema),
  AuditLog: mongoose.model("AuditLog", AuditLogSchema),
  LoginAttempt: mongoose.model("LoginAttempt", LoginAttemptSchema)
};
