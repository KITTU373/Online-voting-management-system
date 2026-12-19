// lib/codes.js
// One-time codes: voter registration codes and password reset codes.
// Codes have 60 bits of randomness, so a plain SHA-256 is enough to store them safely.
const crypto = require("crypto");

// 32 characters, with 0/O and 1/I left out so codes are easy to read aloud and type.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 12;

// Shown as XXXX-XXXX-XXXX.
function generateCode() {
  const bytes = crypto.randomBytes(CODE_LENGTH);
  let out = "";
  for (let i = 0; i < CODE_LENGTH; i++) {
    out += ALPHABET[bytes[i] % ALPHABET.length]; // 256 is a multiple of 32, so there is no bias
    if (i % 4 === 3 && i < CODE_LENGTH - 1) out += "-";
  }
  return out;
}

// Ignore case, spaces and dashes so voters can type the code however they like.
function normalizeCode(code) {
  return String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function hashCode(code) {
  return crypto.createHash("sha256").update(normalizeCode(code)).digest("hex");
}

module.exports = { generateCode, normalizeCode, hashCode, CODE_LENGTH };
