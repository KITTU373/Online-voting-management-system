// scripts/migrate-v2.js
// Moves a database from the first version of this project to the current one.
//   node scripts/migrate-v2.js                      migrate, keep the old votes collection
//   node scripts/migrate-v2.js --drop-legacy        migrate, then delete the old votes collection
//   node scripts/migrate-v2.js --closes-in-days=14  how long old elections stay open (default 30)
//
// What it does:
//   1. Gives every old election an opening and closing time, live results and open access,
//      so it behaves as before. Change these in the admin panel for new elections.
//   2. Turns every old vote (username + candidate) into a VoteRecord (username only) and a
//      sealed Ballot (candidate only, random id). After this the two can no longer be matched.
//   3. The old "votes" collection still ties names to choices. Pass --drop-legacy to delete it
//      once you have checked the result.
require("dotenv").config({ path: require("path").join(__dirname, "..", "..", ".env") });
const crypto = require("crypto");
const mongoose = require("mongoose");
const { Election, VoteRecord, Ballot } = require("../models");
const { loadConfig } = require("../lib/config");
const { seal } = require("../lib/ballot");

async function run() {
  const config = loadConfig();
  const dropLegacy = process.argv.includes("--drop-legacy");
  const daysArg = process.argv.find((a) => a.startsWith("--closes-in-days="));
  const days = daysArg ? Number(daysArg.split("=")[1]) : 30;
  if (!Number.isFinite(days) || days <= 0) throw new Error("--closes-in-days must be a positive number");

  await mongoose.connect(config.mongoUri);
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  const db = mongoose.connection.db;

  // 1. Elections that have no times yet.
  const now = new Date();
  const closes = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
  const elections = await db.collection("elections").updateMany(
    { opensAt: { $exists: false } },
    { $set: { opensAt: new Date(now.getTime() - 24 * 60 * 60 * 1000), closesAt: closes, resultsVisibility: "live", access: "open" } }
  );
  console.log(`Elections updated: ${elections.modifiedCount}`);

  // 2. Old votes.
  const hasLegacy = (await db.listCollections({ name: "votes" }).toArray()).length > 0;
  let moved = 0;
  let skipped = 0;
  if (hasLegacy) {
    const cursor = db.collection("votes").find({});
    for await (const vote of cursor) {
      if (typeof vote.username !== "string" || vote.candidateId === undefined) {
        skipped += 1;
        continue;
      }
      try {
        await VoteRecord.create({ electionId: vote.electionId, username: vote.username, createdAt: vote.createdAt });
      } catch (err) {
        if (err.code === 11000) {
          skipped += 1; // already migrated
          continue;
        }
        throw err;
      }
      await Ballot.create({
        _id: crypto.randomUUID(),
        electionId: vote.electionId,
        sealed: seal(String(vote.candidateId), vote.electionId, config.ballotKey)
      });
      moved += 1;
    }
    console.log(`Votes moved: ${moved}, skipped: ${skipped}`);

    if (dropLegacy) {
      await db.collection("votes").drop();
      console.log('Deleted the old "votes" collection.');
    } else {
      console.log('The old "votes" collection is still there and still shows who voted for whom.');
      console.log("Check the results, then run again with --drop-legacy to delete it.");
    }
  } else {
    console.log("No old votes collection found.");
  }

  const left = await Election.countDocuments();
  console.log(`Done. Elections in the database: ${left}`);
  await mongoose.disconnect();
}

run().catch(async (err) => {
  console.error("Migration error:", err.message);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
