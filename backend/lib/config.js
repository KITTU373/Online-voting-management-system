// lib/config.js
// Reads and checks the settings from the environment (.env).
const crypto = require("crypto");
const path = require("path");

const HEX_64 = /^[0-9a-fA-F]{64}$/;

function loadConfig(env = process.env) {
  const problems = [];

  const ballotKeyHex = env.BALLOT_KEY || "";
  if (!HEX_64.test(ballotKeyHex)) {
    problems.push(
      "BALLOT_KEY must be 64 hex characters (32 bytes). Make one with: " +
        "node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\""
    );
  }

  const port = Number(env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) problems.push("PORT must be a number from 1 to 65535");

  const configuredSecret = env.SESSION_SECRET || "";
  if (configuredSecret && configuredSecret.length < 16) problems.push("SESSION_SECRET must be at least 16 characters");

  // TRUST_PROXY: a number of proxies in front of the server (for example 1), or "true".
  let trustProxy = false;
  if (env.TRUST_PROXY) {
    trustProxy = /^\d+$/.test(env.TRUST_PROXY) ? Number(env.TRUST_PROXY) : env.TRUST_PROXY === "true";
  }

  if (problems.length) {
    const err = new Error("Invalid configuration:\n- " + problems.join("\n- "));
    err.problems = problems;
    throw err;
  }

  const sessionSecretGenerated = !configuredSecret;
  return {
    port,
    mongoUri: env.MONGO_URI || "mongodb://127.0.0.1:27017/online_voting",
    ballotKey: Buffer.from(ballotKeyHex, "hex"),
    sessionSecret: configuredSecret || crypto.randomBytes(32).toString("hex"),
    sessionSecretGenerated,
    trustProxy,
    allowOpenSignup: env.ALLOW_OPEN_SIGNUP === "true",
    uploadsDir: path.resolve(env.UPLOADS_DIR || path.join(__dirname, "..", "uploads")),
    allowedOrigins: [
      "http://127.0.0.1:5500",
      "http://localhost:5500",
      `http://localhost:${port}`,
      `http://127.0.0.1:${port}`,
      ...(env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean)
    ]
  };
}

module.exports = { loadConfig };
