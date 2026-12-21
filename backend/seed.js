// seed.js
// Adds a sample election to an empty database.
//   node seed.js            seed only if there are no elections yet
//   node seed.js --reset    DELETE all users, elections, candidates and votes, then seed
// Demo voters (voter1, voter2) are created only if SEED_DEMO_PASSWORD is set (8+ characters).
// The sample election is open to any logged-in user and shows live results, so it is easy to try.
// Make real elections, voter lists and admin accounts with the admin panel and `npm run create-admin`.
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env") });
const mongoose = require("mongoose");
const { User, Election, Candidate, Eligibility, VoteRecord, Ballot } = require("./models");
const { hashPassword } = require("./lib/auth");

const MONGO_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/online_voting";
const reset = process.argv.includes("--reset");
const demoPassword = process.env.SEED_DEMO_PASSWORD || "";

async function run() {
  console.log("Connecting to MongoDB...");
  await mongoose.connect(MONGO_URI);
  console.log("Connected");

  if (reset) {
    console.log("--reset given: deleting all users, elections, candidates and votes.");
    await Promise.all([
      User.deleteMany({}),
      Election.deleteMany({}),
      Candidate.deleteMany({}),
      Eligibility.deleteMany({}),
      VoteRecord.deleteMany({}),
      Ballot.deleteMany({})
    ]);
  } else if (await Election.countDocuments()) {
    console.log("The database already has elections. Nothing changed. Use --reset to wipe it and seed again.");
    await mongoose.disconnect();
    return;
  }

  console.log("Inserting seed data...");

  const day = 24 * 60 * 60 * 1000;
  const election = await Election.create({
    id: "1",
    name: "Andhra Pradesh Assembly Elections",
    description: "Sample election for trying the app.",
    opensAt: new Date(Date.now() - 60 * 60 * 1000),
    closesAt: new Date(Date.now() + 7 * day),
    resultsVisibility: "live",
    access: "open"
  });

  await Candidate.create([
    {
      electionId: election.id,
      id: "1",
      name: "veerubabu",
      party: "janasena",
      description: "i will provide well education",
      image: "mylogo.jpeg",
      logo: "mylogo.jpeg"
    },
    {
      electionId: election.id,
      id: "2",
      name: "ram",
      party: "TDP",
      description: "i will provide well education, free bus",
      image: "",
      logo: ""
    },
    {
      electionId: election.id,
      id: "3",
      name: "Anji",
      party: "Ysrcp",
      description: "i will provide free education, free bus, food",
      image: "",
      logo: ""
    }
  ]);

  if (demoPassword.length >= 8) {
    const password = await hashPassword(demoPassword);
    await User.create([
      { username: "voter1", password },
      { username: "voter2", password }
    ]);
    console.log("Created demo voters voter1 and voter2 with the password from SEED_DEMO_PASSWORD.");
  } else {
    console.log("No demo voters created. Set SEED_DEMO_PASSWORD (8+ characters) to create them, or sign up in the app.");
  }

  console.log("Seed finished.");
  await mongoose.disconnect();
}

run().catch((err) => {
  console.error("Seed error:", err.message);
  process.exit(1);
});
