const Repository = require("../models/Repository");
const Team = require("../models/Team");
const Alert = require("../models/Alerts");

/**
 * Self-healing utility that finds and removes any Team or Alert records
 * referencing repositories that no longer exist for the given user.
 * 
 * @param {string} userId - The user ID to clean up records for.
 */
async function cleanupOrphanedRecords(userId) {
  try {
    if (!userId) return;

    // Fetch all valid repositories for this user
    const userRepos = await Repository.find({ user: userId }).select("owner repo").lean();
    const validRepoNames = userRepos.map(r => `${r.owner}/${r.repo}`.toLowerCase());

    if (validRepoNames.length === 0) {
      // If there are no repositories left, delete all teams and alerts for this user
      await Team.deleteMany({ userId });
      await Alert.deleteMany({ owner: userId });
      console.log(`[CLEANUP] Purged all teams and alerts for user ${userId} since no repositories exist.`);
    } else {
      // Find all teams for this user and determine if they reference invalid/deleted repos
      const allUserTeams = await Team.find({ userId }).select("_id repoFullName").lean();
      const orphanedTeamIds = [];

      allUserTeams.forEach(t => {
        const repoName = String(t.repoFullName || "").toLowerCase();
        if (!validRepoNames.includes(repoName)) {
          orphanedTeamIds.push(t._id);
        }
      });

      if (orphanedTeamIds.length > 0) {
        await Team.deleteMany({ _id: { $in: orphanedTeamIds } });
        await Alert.deleteMany({ teamId: { $in: orphanedTeamIds } });
        console.log(`[CLEANUP] Purged ${orphanedTeamIds.length} orphaned teams and their alerts for user ${userId}.`);
      }

      // Find all alerts for this user and determine if they reference invalid/deleted repos (by name)
      const allUserAlerts = await Alert.find({ owner: userId }).select("_id repoFullName").lean();
      const orphanedAlertIds = allUserAlerts
        .filter(a => {
          const repoName = String(a.repoFullName || "").toLowerCase();
          return !validRepoNames.includes(repoName);
        })
        .map(a => a._id);

      if (orphanedAlertIds.length > 0) {
        await Alert.deleteMany({ _id: { $in: orphanedAlertIds } });
        console.log(`[CLEANUP] Purged ${orphanedAlertIds.length} orphaned alerts for user ${userId}.`);
      }
    }
  } catch (err) {
    console.error("❌ [CLEANUP] error during cleanupOrphanedRecords:", err);
  }
}

module.exports = { cleanupOrphanedRecords };
