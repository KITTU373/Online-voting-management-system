// lib/ballot.js
// Secret ballots. A vote is stored in two separate places:
//   - VoteRecord: who has voted in an election (no choice)
//   - Ballot:     a sealed choice with a random id (no username, no timestamp)
// The choice is encrypted with AES-256-GCM, so reading the database does not reveal how
// anyone voted without the BALLOT_KEY. The election id is bound to the ciphertext, so a
// ballot cannot be moved to another election.
const crypto = require("crypto");

const VERSION = "v1";

function seal(candidateId, electionId, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(String(electionId), "utf8"));
  const encrypted = Buffer.concat([cipher.update(String(candidateId), "utf8"), cipher.final()]);
  return [VERSION, iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}

// Returns the candidate id. Throws if the ballot was changed or the key is wrong.
function open(sealed, electionId, key) {
  const parts = String(sealed).split(".");
  if (parts.length !== 4 || parts[0] !== VERSION) throw new Error("Unknown ballot format");

  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(parts[1], "base64url"));
  decipher.setAAD(Buffer.from(String(electionId), "utf8"));
  decipher.setAuthTag(Buffer.from(parts[2], "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(parts[3], "base64url")), decipher.final()]).toString("utf8");
}

module.exports = { seal, open };
