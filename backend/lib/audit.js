// lib/audit.js
// A tamper-evident audit log. Every entry stores the hash of the entry before it,
// so editing or deleting an old entry breaks the chain from that point on.
const crypto = require("crypto");

const GENESIS = "0".repeat(64);

function canonical(entry) {
  return JSON.stringify([
    entry.seq,
    new Date(entry.at).toISOString(),
    entry.actor,
    entry.action,
    entry.target,
    entry.details
  ]);
}

function computeHash(prevHash, entry) {
  return crypto.createHash("sha256").update(prevHash + "|" + canonical(entry)).digest("hex");
}

// entries must be sorted by seq, oldest first.
// Returns { ok, checked, brokenAt } where brokenAt is the seq of the first bad entry.
function verifyChain(entries) {
  let prevHash = GENESIS;
  let expectedSeq = 1;
  for (const entry of entries) {
    if (entry.seq !== expectedSeq || entry.prevHash !== prevHash || entry.hash !== computeHash(prevHash, entry)) {
      return { ok: false, checked: expectedSeq - 1, brokenAt: entry.seq };
    }
    prevHash = entry.hash;
    expectedSeq += 1;
  }
  return { ok: true, checked: entries.length, brokenAt: null };
}

// AuditLog is the Mongoose model. A unique index on seq makes two writers at the
// same time collide, and the loser tries again with the next number.
async function appendAudit(AuditLog, { actor, action, target = "", details = {} }) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const last = await AuditLog.findOne().sort({ seq: -1 }).lean();
    const entry = {
      seq: last ? last.seq + 1 : 1,
      at: new Date(),
      actor: String(actor),
      action: String(action),
      target: String(target),
      details: JSON.stringify(details),
      prevHash: last ? last.hash : GENESIS
    };
    entry.hash = computeHash(entry.prevHash, entry);
    try {
      await AuditLog.create(entry);
      return entry;
    } catch (err) {
      if (err.code !== 11000) throw err;
    }
  }
  throw new Error("Could not write the audit log");
}

module.exports = { GENESIS, computeHash, verifyChain, appendAudit };
