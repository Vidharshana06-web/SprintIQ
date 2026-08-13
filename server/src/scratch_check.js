
const mongoose = require("mongoose");
const dotenv = require("dotenv");
dotenv.config();

const Team = require("./models/Team");
const Alert = require("./models/Alerts");
const Repository = require("./models/Repository");

async function run() {
  await mongoose.connect(process.env.MONGO_URI);
  console.log("Connected to DB");

  const teams = await Team.find({});
  console.log("--- TEAMS AND MEMBERS ---");
  for (const t of teams) {
    console.log(`Team: ${t.name}, Repo: ${t.repoFullName}`);
    for (const m of t.members) {
      console.log(` - Member: ${m.githubUsername}, lastActivityAt: ${m.lastActivityAt}, commits7d: ${m.commits7d}`);
    }
  }

  const alerts = await Alert.find({ isActive: true });
  console.log("\n--- ACTIVE ALERTS ---");
  for (const a of alerts) {
    console.log(`Alert: type=${a.type}, repo=${a.repoFullName}, githubUsername=${a.githubUsername}, severity=${a.severity}, inactiveHours=${a.inactiveHours}, msg=${a.message}`);
  }

  const repos = await Repository.find({});
  console.log("\n--- REPOSITORIES ---");
  for (const r of repos) {
    console.log(`Repo: ${r.owner}/${r.repo}, inactiveHours=${r.inactiveHours}, lastCommitTime=${r.lastCommitTime}, lastCommitSha=${r.lastCommitSha}`);
  }

  await mongoose.disconnect();
}

run().catch(console.error);
