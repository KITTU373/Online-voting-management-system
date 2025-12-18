// seed.js
require("dotenv").config();
const mongoose = require("mongoose");

const MONGO_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/online_voting";

const userSchema = new mongoose.Schema({ username: String, password: String });
const electionSchema = new mongoose.Schema({ id: String, name: String });
const candidateSchema = new mongoose.Schema({
  electionId: String,
  id: String,
  name: String,
  party: String,
  description: String,
  image: String,
  logo: String
});

const User = mongoose.model("User", userSchema);
const Election = mongoose.model("Election", electionSchema);
const Candidate = mongoose.model("Candidate", candidateSchema);

async function run() {
  console.log("Connecting to MongoDB:", MONGO_URI);
  await mongoose.connect(MONGO_URI);           // no useNewUrlParser/useUnifiedTopology here
  console.log("Connected");

  // Optional: remove previous test data (safe for dev only)
  await User.deleteMany({});
  await Election.deleteMany({});
  await Candidate.deleteMany({});

  console.log("Inserting seed data...");

  const election = await Election.create({
    id: "1",
    name: "Andhra Pradesh Assembly Elections"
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

  await User.create({ username: "satish", password: "12" });
  await User.create({ username: "vamsi", password: "12" });

  console.log("Seed finished — disconnecting.");
  await mongoose.disconnect();
  console.log("Done.");
}

run().catch(err => {
  console.error("Seed error:", err);
  process.exit(1);
});


