const cron = require("node-cron");
const { runAlertScan } = require("../services/githubService");

function startAlertCron() {
  cron.schedule("*/1 * * * *", async () => {
    console.log("⏱️ [CRON] Background alert scan cron running...");
    try {
      await runAlertScan();
    } catch (e) {
      console.log("❌ [CRON] Background job crashed:", e.message);
    }
  });

  console.log("✅ Alert cron scheduled: every 1 minute");
}

module.exports = { startAlertCron, runAlertScan };
