// scripts/create-admin.js
// Creates an admin account. Run:  npm run create-admin
// The first admin is made a super admin. Later ones are normal admins unless you pass --super.
// For a script, set ADMIN_USERNAME and ADMIN_PASSWORD in the environment instead of typing them.
require("dotenv").config({ path: require("path").join(__dirname, "..", "..", ".env") });
const readline = require("readline");
const mongoose = require("mongoose");
const { Admin } = require("../models");
const { hashPassword } = require("../lib/auth");

const MONGO_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/online_voting";
const USERNAME_RE = /^[A-Za-z0-9_.-]{3,30}$/;

function ask(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    let muted = false;
    const output = {
      write(chunk) {
        if (!muted) process.stdout.write(chunk);
      }
    };
    const rl = readline.createInterface({ input: process.stdin, output, terminal: true });
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write("\n");
      resolve(answer);
    });
    muted = hidden; // show the question, but not what is typed
  });
}

async function run() {
  const username = process.env.ADMIN_USERNAME || (await ask("Admin username: ")).trim();
  const password = process.env.ADMIN_PASSWORD || (await ask("Admin password (12+ characters): ", { hidden: true }));

  if (!USERNAME_RE.test(username)) throw new Error("Username must be 3-30 characters: letters, numbers, dot, dash or underscore");
  if (password.length < 12 || password.length > 128) throw new Error("Password must be 12-128 characters");

  await mongoose.connect(MONGO_URI);
  await Admin.init();

  const first = (await Admin.countDocuments()) === 0;
  const role = first || process.argv.includes("--super") ? "superadmin" : "admin";

  if (await Admin.exists({ username })) throw new Error("That admin already exists");
  await Admin.create({ username, password: await hashPassword(password), role });
  console.log(`Created ${role} "${username}".`);
  await mongoose.disconnect();
}

run().catch(async (err) => {
  console.error("Error:", err.message);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
