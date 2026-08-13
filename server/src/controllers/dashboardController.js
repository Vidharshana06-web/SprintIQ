const Repository = require("../models/Repository");
const Team = require("../models/Team");
const { syncRepositoryAndTeams } = require("../services/githubService");
const { cleanupOrphanedRecords } = require("../utils/dbCleanup");

exports.getDashboardStats = async (req, res) => {
  try {
    const userId = req.user.id;

    // Run database self-healing cleanup of orphaned records first
    await cleanupOrphanedRecords(userId);

    // 1) Get all user repositories and sync them in parallel if stale
    const myRepos = await Repository.find({ user: userId });
    await Promise.all(
      myRepos.map(async (r) => {
        try {
          await syncRepositoryAndTeams(r.owner, r.repo, userId, false);
        } catch (e) {
          console.error(`Failed to sync repo ${r.owner}/${r.repo} during dashboard stats:`, e.message);
        }
      })
    );

    // 2) Active repos count
    const activeRepos = await Repository.countDocuments({ user: userId });

    // 3) Team members count (sum of unique members across active teams)
    const activeRepoNames = new Set(myRepos.map(r => `${r.owner}/${r.repo}`.toLowerCase()));
    const teams = await Team.find({ userId }).select("members repoFullName").lean();
    const activeTeams = teams.filter(t => activeRepoNames.has(String(t.repoFullName || "").trim().toLowerCase()));
    const teamMembers = activeTeams.reduce((sum, t) => sum + (t.members?.length || 0), 0);

    // 4) Active tasks count
    const activeTasks = 0; // standard placeholder logic (UI displays this)

    // 5) Commits in the last 7 days (sum across connected repos from MongoDB cache)
    const updatedRepos = await Repository.find({ user: userId }).lean();
    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    
    let commits7Days = 0;
    updatedRepos.forEach((r) => {
      const count = (r.recentCommits || []).filter(
        (c) => c.date && new Date(c.date) >= since
      ).length;
      commits7Days += count;
    });

    return res.json({
      success: true,
      stats: {
        activeRepos,
        teamMembers,
        activeTasks,
        commits7Days,
      },
    });
  } catch (e) {
    console.error("❌ getDashboardStats error:", e.message);
    return res.status(500).json({ success: false, message: "Failed to load dashboard stats" });
  }
};

exports.getTopContributors = async (req, res) => {
  try {
    const userId = req.user.id;
    const { teamId } = req.query;
    const counts = {}; // { name: commits }

    // ✅ CASE 1: Team-specific contributors
    if (teamId) {
      const team = await Team.findOne({ _id: teamId, userId }).lean();

      if (!team) {
        return res.status(404).json({ success: false, message: "Team not found" });
      }

      if (!team.repoFullName || !team.repoFullName.includes("/")) {
        return res.json({ success: true, contributors: [] });
      }

      const [owner, repo] = team.repoFullName.split("/");

      // Fetch repository cache
      const repoDoc = await Repository.findOne({ user: userId, owner: new RegExp(`^${owner}$`, "i"), repo: new RegExp(`^${repo}$`, "i") }).lean();
      
      if (repoDoc && repoDoc.topContributors) {
        return res.json({ success: true, contributors: repoDoc.topContributors });
      }

      return res.json({ success: true, contributors: [] });
    }

    // ✅ CASE 2: Global contributors (sum of all connected repos)
    const repos = await Repository.find({ user: userId }).lean();

    if (!repos.length) {
      return res.json({ success: true, contributors: [] });
    }

    repos.forEach((r) => {
      (r.topContributors || []).forEach((tc) => {
        counts[tc.name] = (counts[tc.name] || 0) + tc.commits;
      });
    });

    const contributors = Object.entries(counts)
      .map(([name, commits]) => ({ name, commits }))
      .sort((a, b) => b.commits - a.commits)
      .slice(0, 6);

    return res.json({ success: true, contributors });
  } catch (e) {
    console.error("❌ getTopContributors error:", e.message);
    return res.status(500).json({ success: false, message: "Failed to load contributors" });
  }
};