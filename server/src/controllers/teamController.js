const Team = require("../models/Team");
const mongoose = require("mongoose");
const Repository = require("../models/Repository");
const Alert = require("../models/Alerts");
const { syncRepositoryAndTeams } = require("../services/githubService");
const { cleanupOrphanedRecords } = require("../utils/dbCleanup");

const getUserId = (req) => req.user?.id || req.user?._id;

function enforceSingleLeader(members, leaderMemberId) {
  return members.map((m) => {
    const obj = m.toObject ? m.toObject() : m;
    if (String(obj._id) !== String(leaderMemberId) && obj.role === "Leader") {
      return { ...obj, role: "Member" };
    }
    return obj;
  });
}

// GET /api/teams
exports.getTeams = async (req, res) => {
  try {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ success: false, message: "Unauthorized" });

    // 1) Find all active repositories for this user
    const activeRepos = await Repository.find({ user: userId }).select("owner repo").lean();
    const activeRepoNames = new Set(activeRepos.map(r => `${r.owner}/${r.repo}`.toLowerCase()));

    // 2) Find teams
    const teams = await Team.find({ userId }).sort({ createdAt: -1 });

    // 3) Filter teams to only those referencing active repositories
    const filteredTeams = teams.filter(t => activeRepoNames.has(String(t.repoFullName || "").trim().toLowerCase()));

    return res.json({ success: true, teams: filteredTeams });
  } catch (error) {
    console.error("❌ getTeams error:", error);
    return res.status(500).json({ success: false, message: "Failed to fetch teams" });
  }
};

// POST /api/teams
exports.createTeam = async (req, res) => {
  try {
    const { name, description, repoFullName } = req.body;

    if (!repoFullName || !repoFullName.includes("/")) {
      return res.status(400).json({
        success: false,
        message: "Repo must be like owner/repo",
      });
    }

    const [repoOwner, repoName] = repoFullName.trim().split("/");

    const newTeam = await Team.create({
      name,
      description,
      repoFullName: repoFullName.trim(),
      userId: req.user.id,
    });

    // Ensure Repository document is created and synced
    const exists = await Repository.findOne({
      user: req.user.id,
      owner: new RegExp(`^${repoOwner}$`, "i"),
      repo: new RegExp(`^${repoName}$`, "i"),
    });

    if (!exists) {
      await Repository.create({
        user: req.user.id,
        owner: repoOwner,
        repo: repoName,
        status: "ACTIVE",
        lastCommitTime: null,
        inactiveHours: 0,
        lastChecked: new Date(0),
      });
    }

    // Trigger initial background sync
    try {
      await syncRepositoryAndTeams(repoOwner, repoName, req.user.id, true);
    } catch (err) {
      console.error("Failed initial team sync:", err.message);
    }

    // Reload team to get synced values
    const finalTeam = await Team.findById(newTeam._id);

    return res.json({ success: true, team: finalTeam });
  } catch (err) {
    console.error("❌ createTeam error:", err);
    return res.status(500).json({ success: false, message: "Failed to create team" });
  }
};

// GET /api/teams/:teamId
exports.getTeamById = async (req, res) => {
  try {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ success: false, message: "Unauthorized" });

    const { teamId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(teamId)) {
      return res.status(400).json({ success: false, message: "Invalid team id" });
    }

    const team = await Team.findOne({ _id: teamId, userId });
    if (!team) return res.status(404).json({ success: false, message: "Team not found" });

    // Verify repository exists
    if (!team.repoFullName || !team.repoFullName.includes("/")) {
      return res.status(404).json({ success: false, message: "Team repository no longer exists" });
    }

    const [owner, repo] = team.repoFullName.split("/");
    const repoExists = await Repository.findOne({
      user: userId,
      owner: new RegExp(`^${owner}$`, "i"),
      repo: new RegExp(`^${repo}$`, "i"),
    });

    if (!repoExists) {
      return res.status(404).json({ success: false, message: "Team repository no longer exists" });
    }

    // Sync team repository in the background if stale
    try {
      await syncRepositoryAndTeams(owner, repo, userId, false);
    } catch (err) {
      console.error("Failed to sync team repo on getTeamById:", err.message);
    }

    const updatedTeam = await Team.findOne({ _id: teamId, userId });

    return res.json({ success: true, team: updatedTeam });
  } catch (error) {
    console.error("❌ getTeamById error:", error);
    return res.status(500).json({ success: false, message: "Failed to fetch team" });
  }
};

// POST /api/teams/:teamId/members
exports.addMember = async (req, res) => {
  try {
    const { teamId } = req.params;
    const { email, role, tasks, githubUsername } = req.body;

    const team = await Team.findById(teamId);
    if (!team) {
      return res.status(404).json({
        success: false,
        message: "Team not found",
      });
    }

    if (!githubUsername || !githubUsername.trim()) {
      return res.status(400).json({
        success: false,
        message: "GitHub Username is required",
      });
    }

    team.members.push({
      email,
      role,
      tasks: Array.isArray(tasks) ? tasks.filter(Boolean) : [],
      githubUsername: githubUsername.trim(),
      commitsThisWeek: 0,
    });

    await team.save();

    // Trigger force sync to update the new member's commits
    if (team.repoFullName && team.repoFullName.includes("/")) {
      const [owner, repo] = team.repoFullName.split("/");
      try {
        await syncRepositoryAndTeams(owner, repo, team.userId, true);
      } catch (err) {
        console.error("Failed to sync team repo after adding member:", err.message);
      }
    }

    const updatedTeam = await Team.findById(teamId);
    return res.json({ success: true, team: updatedTeam });
  } catch (err) {
    console.error("❌ addMember error:", err);
    return res.status(500).json({
      success: false,
      message: "Add member failed",
    });
  }
};

// PUT /api/teams/:teamId/members/:memberId
exports.updateMember = async (req, res) => {
  try {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ success: false, message: "Unauthorized" });

    const { teamId, memberId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(teamId)) {
      return res.status(400).json({ success: false, message: "Invalid team id" });
    }

    const team = await Team.findOne({ _id: teamId, userId });
    if (!team) return res.status(404).json({ success: false, message: "Team not found" });

    const member = team.members.id(memberId);
    if (!member) return res.status(404).json({ success: false, message: "Member not found" });

    const { email, role, tasks, commitsThisWeek, githubUsername } = req.body;

    if (email?.trim()) member.email = email.trim().toLowerCase();
    if (githubUsername?.trim()) member.githubUsername = githubUsername.trim();
    member.role = role === "Leader" ? "Leader" : "Member";
    // Clear and push tasks to ensure Mongoose change tracking cast/validation works perfectly
    member.tasks = [];
    if (Array.isArray(tasks)) {
      tasks.forEach((t) => {
        if (t && t.title) {
          member.tasks.push({
            title: t.title.trim(),
            dueDate: t.dueDate ? new Date(t.dueDate) : null,
            status: t.status || "PENDING",
            createdAt: t.createdAt || new Date(),
          });
        }
      });
    }
    if (commitsThisWeek !== undefined) member.commitsThisWeek = Number(commitsThisWeek || 0);

    if (member.role === "Leader") {
      team.members = enforceSingleLeader(team.members, member._id);
    }

    team.markModified("members");
    await team.save();

    // Trigger sync to get latest commit metadata
    if (team.repoFullName && team.repoFullName.includes("/")) {
      const [owner, repo] = team.repoFullName.split("/");
      try {
        await syncRepositoryAndTeams(owner, repo, userId, true);
      } catch (err) {
        console.error("Failed to sync after updating member:", err.message);
      }
    }

    const updatedTeam = await Team.findOne({ _id: teamId, userId });
    return res.json({ success: true, team: updatedTeam });
  } catch (e) {
    console.error("❌ updateMember error:", e);
    return res.status(500).json({ success: false, message: "Failed to update member" });
  }
};

// PUT /api/teams/:teamId/members/:memberId/tasks/:taskId
exports.updateTaskStatus = async (req, res) => {
  try {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ success: false, message: "Unauthorized" });

    const { teamId, memberId, taskId } = req.params;
    const { status } = req.body;

    if (!["PENDING", "IN_PROGRESS", "DONE"].includes(status)) {
      return res.status(400).json({ success: false, message: "Invalid status" });
    }

    const team = await Team.findOne({ _id: teamId, userId });
    if (!team) return res.status(404).json({ success: false, message: "Team not found" });

    const member = team.members.id(memberId);
    if (!member) return res.status(404).json({ success: false, message: "Member not found" });

    const task = member.tasks.id(taskId);
    if (!task) return res.status(404).json({ success: false, message: "Task not found" });

    task.status = status;
    team.markModified("members");
    await team.save();

    // Trigger sync to get latest analytics and alerts based on task changes
    if (team.repoFullName && team.repoFullName.includes("/")) {
      const [owner, repo] = team.repoFullName.split("/");
      try {
        await syncRepositoryAndTeams(owner, repo, userId, true);
      } catch (err) {
        console.error("Failed to sync team repo after updating task status:", err.message);
      }
    }

    const updatedTeam = await Team.findOne({ _id: teamId, userId });
    return res.json({ success: true, team: updatedTeam });
  } catch (err) {
    console.error("❌ updateTaskStatus error:", err);
    return res.status(500).json({ success: false, message: "Failed to update task status" });
  }
};

// DELETE /api/teams/:teamId/members/:memberId
exports.deleteMember = async (req, res) => {
  try {
    const { teamId, memberId } = req.params;

    const team = await Team.findById(teamId);
    if (!team) {
      return res.status(404).json({
        success: false,
        message: "Team not found",
      });
    }

    const member = team.members.id(memberId);
    if (!member) {
      return res.status(404).json({
        success: false,
        message: "Member not found",
      });
    }

    const githubUsername = (member.githubUsername || "").trim();
    const memberEmail = (member.email || "").trim();

    member.deleteOne();
    await team.save();

    // Resolve alerts for that member
    const alertQuery = { teamId: teamId, isActive: true };
    if (githubUsername) alertQuery.githubUsername = githubUsername;
    else if (memberEmail) alertQuery.memberEmail = memberEmail;

    await Alert.updateMany(alertQuery, {
      isActive: false,
      resolvedAt: new Date(),
    });

    // Trigger team sync to recalculate metrics
    if (team.repoFullName && team.repoFullName.includes("/")) {
      const [owner, repo] = team.repoFullName.split("/");
      try {
        await syncRepositoryAndTeams(owner, repo, team.userId, true);
      } catch (err) {
        console.error("Failed to sync team repo after deleting member:", err.message);
      }
    }

    const updatedTeam = await Team.findById(teamId);
    return res.json({ success: true, team: updatedTeam });
  } catch (err) {
    console.error("❌ deleteMember error:", err);
    return res.status(500).json({
      success: false,
      message: "Delete failed",
    });
  }
};

// DELETE /api/teams/:teamId
exports.deleteTeam = async (req, res) => {
  try {
    const { teamId } = req.params;

    const team = await Team.findById(teamId);
    if (!team) {
      return res.status(404).json({ success: false, message: "Team not found" });
    }

    // 1. Delete all alerts for this team from the Alerts collection
    await Alert.deleteMany({ teamId: teamId });

    // 2. Delete connected repo record if no other teams are using it
    if (team.repoFullName && team.repoFullName.includes("/")) {
      const [owner, repo] = team.repoFullName.split("/");
      const otherTeams = await Team.find({
        _id: { $ne: teamId },
        repoFullName: new RegExp(`^${owner}/${repo}$`, "i"),
        userId: req.user.id,
      });

      if (otherTeams.length === 0) {
        await Repository.deleteMany({
          user: req.user.id,
          owner: new RegExp(`^${owner}$`, "i"),
          repo: new RegExp(`^${repo}$`, "i"),
        });

        // Also delete any other remaining alerts for this repository name
        await Alert.deleteMany({
          repoFullName: new RegExp(`^${owner}/${repo}$`, "i"),
          owner: req.user.id,
        });
      }
    }

    // 3. Delete the team itself
    await Team.deleteOne({ _id: teamId });

    // 4. Run the database-level self-healing cleanup
    await cleanupOrphanedRecords(req.user.id);

    // 5. Regenerate alerts using only remaining repositories
    const remainingRepos = await Repository.find({ user: req.user.id });
    for (const r of remainingRepos) {
      try {
        await syncRepositoryAndTeams(r.owner, r.repo, req.user.id, true);
      } catch (err) {
        console.error(`Failed to sync remaining repo ${r.owner}/${r.repo}:`, err.message);
      }
    }

    return res.json({ success: true, message: "Team deleted + cleanup done" });
  } catch (err) {
    console.error("❌ deleteTeam error:", err);
    return res.status(500).json({ success: false, message: "Delete failed" });
  }
};

// GET /api/teams/:teamId/analytics
exports.getTeamAnalytics = async (req, res) => {
  try {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ success: false, message: "Unauthorized" });

    const { teamId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(teamId)) {
      return res.status(400).json({ success: false, message: "Invalid team id" });
    }

    const team = await Team.findOne({ _id: teamId, userId });
    if (!team) return res.status(404).json({ success: false, message: "Team not found" });

    // Background sync check if stale
    if (team.repoFullName && team.repoFullName.includes("/")) {
      const [owner, repo] = team.repoFullName.split("/");
      try {
        await syncRepositoryAndTeams(owner, repo, userId, false);
      } catch (err) {
        console.error("Failed to sync team repo in getTeamAnalytics:", err.message);
      }
    }

    const updatedTeam = await Team.findOne({ _id: teamId, userId });

    return res.json({
      success: true,
      analytics: updatedTeam.analytics || null,
      members: updatedTeam.members,
      repoFullName: updatedTeam.repoFullName,
    });
  } catch (err) {
    console.error("❌ getTeamAnalytics error:", err);
    return res.status(500).json({ success: false, message: "Failed to get analytics" });
  }
};

// POST /api/teams/:teamId/refresh-analytics
exports.refreshTeamAnalytics = async (req, res) => {
  try {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ success: false, message: "Unauthorized" });

    const { teamId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(teamId)) {
      return res.status(400).json({ success: false, message: "Invalid team id" });
    }

    const team = await Team.findOne({ _id: teamId, userId });
    if (!team) return res.status(404).json({ success: false, message: "Team not found" });

    if (!team.repoFullName || !team.repoFullName.includes("/")) {
      return res.status(400).json({
        success: false,
        message: "Team repoFullName missing or invalid (must be owner/repo)",
      });
    }

    const [owner, repo] = team.repoFullName.split("/");

    // Force sync the repository
    await syncRepositoryAndTeams(owner, repo, userId, true);

    const updatedTeam = await Team.findOne({ _id: teamId, userId });

    return res.json({
      success: true,
      analytics: updatedTeam.analytics,
      members: updatedTeam.members,
      repoFullName: updatedTeam.repoFullName,
    });
  } catch (err) {
    console.error("❌ refreshTeamAnalytics error:", err);
    return res.status(500).json({ success: false, message: "Failed to refresh analytics" });
  }
};
