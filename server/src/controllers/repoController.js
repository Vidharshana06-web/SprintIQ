const Repository = require("../models/Repository");
const Alert = require("../models/Alerts");
const Team = require("../models/Team");
const { syncRepositoryAndTeams } = require("../services/githubService");
const { cleanupOrphanedRecords } = require("../utils/dbCleanup");

// POST /api/repos/add
exports.addRepository = async (req, res) => {
  try {
    const { owner, repo } = req.body;

    if (!owner || !repo) {
      return res.status(400).json({ success: false, message: "owner and repo are required" });
    }

    const exists = await Repository.findOne({ user: req.user.id, owner: new RegExp(`^${owner}$`, "i"), repo: new RegExp(`^${repo}$`, "i") });
    if (exists) {
      return res.status(400).json({ success: false, message: "Repository already added" });
    }

    // Create the record initially
    const newRepo = await Repository.create({
      user: req.user.id,
      owner,
      repo,
      status: "ACTIVE",
      lastCommitTime: null,
      inactiveHours: 0,
      lastChecked: new Date(0),
    });

    // Run dynamic sync immediately (force=true)
    const syncedRepo = await syncRepositoryAndTeams(owner, repo, req.user.id, true);

    return res.status(201).json({
      success: true,
      message: "Repository added successfully",
      repository: syncedRepo
    });
  } catch (error) {
    console.error("addRepository error:", error.message);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to add repository",
    });
  }
};

// GET /api/repos
exports.getMyRepositories = async (req, res) => {
  try {
    const repos = await Repository.find({ user: req.user.id });

    // Sync stale repos in parallel (only fetches GitHub if stale)
    const syncedRepos = await Promise.all(
      repos.map(async (r) => {
        try {
          return await syncRepositoryAndTeams(r.owner, r.repo, req.user.id, false);
        } catch (e) {
          console.error(`Failed to sync repo ${r.owner}/${r.repo} during list:`, e.message);
          return r; // fallback to cached
        }
      })
    );

    // Return the freshly synced repos sorted by creation date desc
    const sortedRepos = [...syncedRepos].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    return res.json({ success: true, repos: sortedRepos });
  } catch (e) {
    console.error("getMyRepositories error:", e.message);
    return res.status(500).json({ success: false, message: "Failed to fetch repositories" });
  }
};

// GET /api/repos/:id
exports.getRepositoryById = async (req, res) => {
  try {
    const repo = await Repository.findOne({ _id: req.params.id, user: req.user.id });
    if (!repo) {
      return res.status(404).json({ success: false, message: "Repo not found" });
    }

    // Sync repo if stale before returning
    const synced = await syncRepositoryAndTeams(repo.owner, repo.repo, req.user.id, false);

    return res.json({ success: true, repo: synced });
  } catch (e) {
    console.error("getRepositoryById error:", e.message);
    return res.status(500).json({ success: false, message: "Failed to fetch repository" });
  }
};

// PUT /api/repos/:id/refresh
exports.refreshRepository = async (req, res) => {
  try {
    const repoDoc = await Repository.findOne({ _id: req.params.id, user: req.user.id });

    if (!repoDoc) {
      return res.status(404).json({ success: false, message: "Repository not found" });
    }

    // Force sync from GitHub
    const synced = await syncRepositoryAndTeams(repoDoc.owner, repoDoc.repo, req.user.id, true);

    return res.status(200).json({
      success: true,
      message: "Repository refreshed",
      repo: synced,
    });
  } catch (error) {
    console.error("refreshRepository error:", error.message);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to refresh repository",
    });
  }
};

// PUT /api/repos/refresh-all
exports.refreshAllRepositories = async (req, res) => {
  try {
    const repos = await Repository.find({ user: req.user.id });

    // Force sync all repos from GitHub
    const updated = await Promise.all(
      repos.map(async (r) => {
        try {
          return await syncRepositoryAndTeams(r.owner, r.repo, req.user.id, true);
        } catch (e) {
          console.error(`Failed to refresh repo ${r.owner}/${r.repo}:`, e.message);
          return r;
        }
      })
    );

    return res.json({ success: true, repos: updated });
  } catch (error) {
    console.error("refreshAllRepositories error:", error.message);
    return res.status(500).json({ success: false, message: "Failed to refresh all repositories" });
  }
};

// DELETE /api/repos/:id
exports.deleteRepository = async (req, res) => {
  try {
    const repo = await Repository.findOne({
      _id: req.params.id,
      user: req.user.id,
    });

    if (!repo) {
      return res.status(404).json({
        success: false,
        message: "Repository not found",
      });
    }

    const escapedOwner = repo.owner.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const escapedRepo = repo.repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const repoRegex = new RegExp(`^${escapedOwner}/${escapedRepo}$`, "i");

    // 1. Delete all alerts for this repository from the Alerts collection
    await Alert.deleteMany({
      repoFullName: repoRegex,
      owner: req.user.id,
    });

    // 2. Delete all teams associated with this repository from the Teams collection
    await Team.deleteMany({
      repoFullName: repoRegex,
      userId: req.user.id,
    });

    // 3. Delete the repository itself from the Repositories collection
    await repo.deleteOne();

    // 4. Run the database-level self-healing cleanup
    await cleanupOrphanedRecords(req.user.id);

    // 5. Regenerate alerts using only the remaining repositories
    const remainingRepos = await Repository.find({ user: req.user.id });
    for (const r of remainingRepos) {
      try {
        await syncRepositoryAndTeams(r.owner, r.repo, req.user.id, true);
      } catch (err) {
        console.error(`Failed to sync remaining repo ${r.owner}/${r.repo}:`, err.message);
      }
    }

    res.json({
      success: true,
      message: "Repository and all related teams/alerts removed successfully",
    });
  } catch (err) {
    console.error("Delete repo failed:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// GET /api/repos/recent-commits (from cache)
exports.getRecentCommits = async (req, res) => {
  try {
    const myRepos = await Repository.find({ user: req.user.id }).lean();

    if (!myRepos.length) {
      return res.json({ success: true, commits: [] });
    }

    // Map cached commits from all user repos
    const allCommits = myRepos.flatMap((r) => 
      (r.recentCommits || []).map((c) => ({
        owner: r.owner,
        repo: r.repo,
        message: c.message || "No message",
        author: c.author || "Unknown",
        date: c.date || null,
        url: c.url || null,
      }))
    );

    // Filter commits with valid dates and sort latest first
    const filteredCommits = allCommits.filter((x) => x.date);
    filteredCommits.sort((a, b) => new Date(b.date) - new Date(a.date));

    return res.json({
      success: true,
      commits: filteredCommits.slice(0, 15),
    });
  } catch (error) {
    console.error("getRecentCommits error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to load recent commits",
    });
  }
};