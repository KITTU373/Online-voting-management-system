// server.js
// Connects to MongoDB and starts the app. See app.js for the routes.
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env") }); // one .env in the project root
const mongoose = require("mongoose");

const { loadConfig } = require("./lib/config");
const { createApp } = require("./app");

async function start() {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }

  if (config.sessionSecretGenerated) {
    console.warn("SESSION_SECRET is not set. Using a random one, so everyone must log in again after a restart.");
  }

  console.log("Connecting to MongoDB...");
  try {
    await mongoose.connect(config.mongoUri);
    // Build the unique indexes before taking requests. They are what stops double votes.
    await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
    console.log("MongoDB connected");
  } catch (err) {
    console.error("MongoDB connection failed:", err.message);
    process.exit(1);
  }

  const server = createApp(config).listen(config.port, () => {
    console.log(`Server running at http://localhost:${config.port}`);
  });

  const shutdown = () => {
    server.close(async () => {
      await mongoose.disconnect();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

start();
