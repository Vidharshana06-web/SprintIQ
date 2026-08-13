const axios = require("axios");
const Repository = require("../models/Repository");
const Team = require("../models/Team");
const Alert = require("../models/Alerts");
const { buildTeamAnalytics } = require("./githubAnalytics");

const github = axios.create({
  baseURL: "https://api.github.com",
  headers: {
    Accept: "application/vnd.github+json",
    ...(process.env.GITHUB_TOKEN
      ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` }
      : {}),
  },
});

// ✅ Repo last commit time (overall repo)
async function getLastCommitTime(repoFullName) {
  const url = `/repos/${repoFullName}/commits`;
  const res = await github.get(url, { params: { per_page: 1 } });
  const commits = res.data || [];
  if (!commits.length) return null;
  return new Date(commits[0].commit.author.date);
}

// ✅ Member commits in last 7 days (repo-specific)
async function getMemberCommitsThisWeek(repoFullName, username) {
  if (!repoFullName || !username) return 0;

  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const url = `/repos/${repoFullName}/commits`;

  let page = 1;
  let total = 0;

  while (page <= 10) {
    const r = await github.get(url, {
      params: {
        author: username,
        since,
        per_page: 100,
        page,
      },
    });

    const commits = r.data || [];
    total += commits.length;

    if (commits.length < 100) break;
    page++;
  }

  return total;
}

// ✅ Member last commit time (repo-specific)
async function getMemberLastCommitTime(repoFullName, username) {
  if (!repoFullName || !username) return null;

  const url = `/repos/${repoFullName}/commits`;
  const r = await github.get(url, {
    params: {
      author: username,
      per_page: 1,
    },
  });

  const commits = r.data || [];
  if (!commits.length) return null;

  return new Date(commits[0].commit.author.date);
}

// ✅ Verify repo exists (useful at Create Team time)
async function verifyRepoExists(repoFullName) {
  if (!repoFullName) return false;
  try {
    await github.get(`/repos/${repoFullName}`);
    return true;
  } catch {
    return false;
  }
}

// ✅ central sync function
async function syncRepositoryAndTeams(owner, repo, userId, force = false) {
  const repoFullName = `${owner}/${repo}`.toLowerCase();
  
  // Find repository document
  let repoDoc = await Repository.findOne({ user: userId, owner: new RegExp(`^${owner}$`, "i"), repo: new RegExp(`^${repo}$`, "i") });
  if (!repoDoc) {
    console.log(`[SYNC] Repository ${repoFullName} not found in database for user ${userId}. Skipping sync.`);
    return null;
  }

  const timeSinceLastCheck = Date.now() - new Date(repoDoc.lastChecked || 0).getTime();
  
  // If cache is fresh (< 3 seconds) and we are not forcing, skip sync
  if (!force && timeSinceLastCheck < 3000 && repoDoc.lastCommitSha) {
    console.log(`[SYNC] Repository ${repoFullName} cache is fresh (${timeSinceLastCheck / 1000}s ago). Skipping GitHub sync.`);
    
    // Still update associated teams and regenerate alerts to reflect local task/member changes
    const teams = await Team.find({
      repoFullName: new RegExp(`^${repoDoc.owner}/${repoDoc.repo}$`, "i"),
      userId: repoDoc.user
    });
    await generateDynamicAlertsForRepo(repoDoc, teams);

    return repoDoc;
  }

  console.log(`[SYNC] Syncing repository ${repoFullName} for user ${userId}...`);

  try {
    // 1. Get latest commit to check for changes
    let commits = [];
    try {
      const url = `/repos/${repoDoc.owner}/${repoDoc.repo}/commits`;
      const res = await github.get(url, { params: { per_page: 1 } });
      commits = res.data || [];
    } catch (e) {
      if (e.response?.status === 404) {
        console.warn(`[SYNC] Repository ${repoFullName} not found on GitHub.`);
        return repoDoc;
      }
      throw e;
    }

    if (commits.length === 0) {
      repoDoc.status = "EMPTY";
      repoDoc.lastCommitTime = null;
      repoDoc.inactiveHours = null;
      repoDoc.lastCommitSha = "";
      repoDoc.recentCommits = [];
      repoDoc.lastChecked = new Date();
      await repoDoc.save();
      return repoDoc;
    }

    const latestSha = commits[0].sha;
    const latestCommitTime = new Date(commits[0].commit.author.date);

    // If SHA matches and not forcing, just update lastChecked and skip heavy fetches
    if (!force && repoDoc.lastCommitSha === latestSha) {
      console.log(`[SYNC] Repository ${repoFullName} SHA matches (${latestSha}). Cache is validated.`);
      repoDoc.lastChecked = new Date();
      // recalculate inactiveHours with current time
      if (repoDoc.lastCommitTime) {
        const diffHours = (Date.now() - new Date(repoDoc.lastCommitTime).getTime()) / (1000 * 60 * 60);
        repoDoc.inactiveHours = Math.floor(diffHours);
        repoDoc.status = repoDoc.inactiveHours > 6 ? "RISK" : "ACTIVE";
      }
      await repoDoc.save();

      // Still update associated teams and regenerate alerts to reflect local task/member changes
      const teams = await Team.find({
        repoFullName: new RegExp(`^${repoDoc.owner}/${repoDoc.repo}$`, "i"),
        userId: repoDoc.user
      });
      await generateDynamicAlertsForRepo(repoDoc, teams);

      return repoDoc;
    }

    // 2. Fetch recent 15 commits
    const commits15Res = await github.get(`/repos/${repoDoc.owner}/${repoDoc.repo}/commits`, {
      params: { per_page: 15 }
    });
    const recentCommits = (commits15Res.data || []).map(c => ({
      message: c.commit?.message || "No message",
      author: c.commit?.author?.name || c.author?.login || "Unknown",
      date: c.commit?.author?.date ? new Date(c.commit.author.date) : null,
      url: c.html_url || null
    }));

    // 3. Fetch commits in the last 7 days
    const since7DaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const commits7dRes = await github.get(`/repos/${repoDoc.owner}/${repoDoc.repo}/commits`, {
      params: { since: since7DaysAgo, per_page: 100 }
    });
    const commits7d = commits7dRes.data || [];

    // Calculate top contributors
    const contributorCounts = {};
    commits7d.forEach(c => {
      const author = c.author?.login || c.commit?.author?.name || "Unknown";
      contributorCounts[author] = (contributorCounts[author] || 0) + 1;
    });
    const topContributors = Object.entries(contributorCounts)
      .map(([name, commits]) => ({ name, commits }))
      .sort((a, b) => b.commits - a.commits)
      .slice(0, 6);

    // Save Repository cache
    const diffHours = (Date.now() - latestCommitTime.getTime()) / (1000 * 60 * 60);
    repoDoc.lastCommitSha = latestSha;
    repoDoc.lastCommitTime = latestCommitTime;
    repoDoc.inactiveHours = Math.floor(diffHours);
    repoDoc.status = repoDoc.inactiveHours > 6 ? "RISK" : "ACTIVE";
    repoDoc.recentCommits = recentCommits;
    repoDoc.topContributors = topContributors;
    repoDoc.lastChecked = new Date();
    await repoDoc.save();

    // 4. Update associated Teams
    const teams = await Team.find({
      repoFullName: new RegExp(`^${repoDoc.owner}/${repoDoc.repo}$`, "i"),
      userId: repoDoc.user
    });

    for (const team of teams) {
      // Re-map team members with their commits
      for (const m of team.members) {
        if (!m.githubUsername) continue;

        const mUsername = m.githubUsername.toLowerCase();
        
        // Filter member commits from the 7d commits
        const memberCommits = commits7d.filter(c => {
          const authorLogin = (c.author?.login || "").toLowerCase();
          const authorName = (c.commit?.author?.name || "").toLowerCase();
          return authorLogin === mUsername || authorName === mUsername;
        });

        m.commits7d = memberCommits.length;
        m.commitsThisWeek = m.commits7d;

        if (memberCommits.length > 0) {
          m.lastActivityAt = new Date(memberCommits[0].commit.author.date);
        } else if (!m.lastActivityAt) {
          // Fallback to fetch their single last commit if not cached
          try {
            const mRes = await github.get(`/repos/${repoDoc.owner}/${repoDoc.repo}/commits`, {
              params: { author: m.githubUsername, per_page: 1 }
            });
            const mCommits = mRes.data || [];
            if (mCommits.length > 0) {
              m.lastActivityAt = new Date(mCommits[0].commit.author.date);
            }
          } catch (e) {
            console.warn(`[SYNC] Failed to fetch last activity for member ${m.githubUsername}:`, e.message);
          }
        }
        m.lastSyncedAt = new Date();
      }

      // Build daily commits trend map for the team (last 7 days)
      const teamDailyMap = {};
      const today = new Date();
      for (let i = 6; i >= 0; i--) {
        const d = new Date();
        d.setDate(today.getDate() - i);
        const iso = d.toISOString().split("T")[0];
        teamDailyMap[iso] = 0;
      }

      commits7d.forEach(c => {
        const dt = c.commit?.author?.date?.split("T")[0];
        if (dt && teamDailyMap.hasOwnProperty(dt)) {
          teamDailyMap[dt]++;
        }
      });

      const dailyCommits7d = Object.keys(teamDailyMap).sort().map(date => ({
        date,
        commits: teamDailyMap[date]
      }));

      // Compute base analytics
      const baseAnalytics = buildTeamAnalytics(team.members);
      team.analytics = {
        ...baseAnalytics,
        dailyCommits7d,
        updatedAt: new Date()
      };

      team.markModified("members");
      await team.save();
    }

    // 5. Generate/update Alerts for this repository across all its teams
    await generateDynamicAlertsForRepo(repoDoc, teams);

    console.log(`[SYNC] Repository ${repoFullName} synchronized successfully!`);
  } catch (error) {
    console.error(`[SYNC] Error syncing repository ${repoFullName}:`, error.message);
  }

  return repoDoc;
}

// ✅ Dynamic Alert Generator - Generates exactly one alert per repository and alert type
async function generateDynamicAlertsForRepo(repoDoc, teamsDocList = []) {
  const repoFullName = `${repoDoc.owner}/${repoDoc.repo}`;
  const now = new Date();
  const escapeRegExp = (string) => string.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  // Sort teams so the most recently updated ones come first
  const sortedTeams = [...teamsDocList].sort((a, b) => {
    const timeA = new Date(a.updatedAt || a.createdAt || 0).getTime();
    const timeB = new Date(b.updatedAt || b.createdAt || 0).getTime();
    return timeB - timeA;
  });

  // Collect all members from all teams of this repository, deduplicating by githubUsername
  const allMembers = [];
  const seenUsernames = new Set();
  for (const team of sortedTeams) {
    for (const m of team.members) {
      const username = (m.githubUsername || "").trim().toLowerCase();
      if (!username) continue;

      if (!seenUsernames.has(username)) {
        seenUsernames.add(username);
        allMembers.push({
          member: m,
          teamId: team._id,
          userId: team.userId,
          totalCommits7d: team.analytics?.totalCommits7d || 0
        });
      }
    }
  }

  const candidateAlerts = {
    INACTIVITY: [],
    DEADLINE: [],
    WORKLOAD: [],
    QUALITY: [],
    DEPENDENCY: []
  };

  if (true) { // Generate repository-level alerts only (no member-specific alerts)
    // Generate repo-level fallbacks if no teams/members exist
    // 1. INACTIVITY
    let inactivitySev = "INFO";
    let inactivityMsg = `🟢 Repository recently refreshed. Normal activity.`;
    let inactivityRec = `Maintain regular coding activity to keep the repository up to date.`;

    if (repoDoc.inactiveHours >= 168) {
      inactivitySev = "CRITICAL";
      inactivityMsg = `🔴 No commits for many days: Repository ${repoFullName} has been inactive for ${Math.floor(repoDoc.inactiveHours / 24)} days.`;
      inactivityRec = `Please coordinate with the team to push updates to the repository immediately.`;
    } else if (repoDoc.inactiveHours >= 72) {
      inactivitySev = "CRITICAL";
      inactivityMsg = `🔴 Repository inactive for a long period: Repository ${repoFullName} has been inactive for ${repoDoc.inactiveHours} hours.`;
      inactivityRec = `Please coordinate with the team to push updates to the repository immediately.`;
    } else if (repoDoc.inactiveHours >= 6) {
      inactivitySev = "WARNING";
      inactivityMsg = `🟡 Repository inactive for several hours: Repository ${repoFullName} has been inactive for ${repoDoc.inactiveHours} hours.`;
      inactivityRec = `Please push a commit or coordinate with team members to ensure progress.`;
    }

    candidateAlerts.INACTIVITY.push({
      severity: inactivitySev,
      message: inactivityMsg,
      recommendation: inactivityRec,
      githubUsername: "",
      memberEmail: "",
      memberName: "",
      inactiveHours: repoDoc.inactiveHours || 0,
      lastCommitTime: repoDoc.lastCommitTime,
      teamId: null,
      metric: repoDoc.inactiveHours || 0
    });

    // 2. QUALITY
    let qualitySev = "INFO";
    let qualityMsg = `🟢 Quality Check: Repository is in a healthy state.`;
    let qualityRec = `Code quality and velocity align with team requirements.`;

    if (repoDoc.recentCommits.length === 0) {
      qualitySev = "WARNING";
      qualityMsg = `📈 Slow development progress: Repository has no recent commits.`;
      qualityRec = `Slow development progress detected. Please push outstanding changes.`;
    }

    candidateAlerts.QUALITY.push({
      severity: qualitySev,
      message: qualityMsg,
      recommendation: qualityRec,
      githubUsername: "",
      memberEmail: "",
      memberName: "",
      inactiveHours: repoDoc.inactiveHours || 0,
      lastCommitTime: repoDoc.lastCommitTime,
      teamId: null,
      metric: 0
    });
  } else {
    // Generate alerts based on member performance
    for (const { member: m, teamId, totalCommits7d } of allMembers) {
      const username = (m.githubUsername || "").trim();
      if (!username) continue;
      const email = m.email || "";

      // A. INACTIVITY
      const mInactiveHours = m.lastActivityAt
        ? Math.max(0, Math.floor((now.getTime() - new Date(m.lastActivityAt).getTime()) / (1000 * 60 * 60)))
        : 9999;

      let inactivitySev = "INFO";
      let inactivityMsg = "";
      let inactivityRec = "";

      if (mInactiveHours >= 168) {
        inactivitySev = "CRITICAL";
        inactivityMsg = `🔴 No commits for many days: ${username} has no commits for ${mInactiveHours === 9999 ? "a long time" : `${Math.floor(mInactiveHours / 24)} days`}.`;
        inactivityRec = `Please make commits to the repository immediately, or contact your Team Leader to report any blockers.`;
      } else if (mInactiveHours >= 72) {
        inactivitySev = "CRITICAL";
        inactivityMsg = `🔴 Repository inactive for a long period: ${username} has no commits for ${mInactiveHours} hours.`;
        inactivityRec = `Please make commits to the repository immediately, or contact your Team Leader to report any blockers.`;
      } else if (mInactiveHours >= 24) {
        inactivitySev = "WARNING";
        inactivityMsg = `🟡 Repository inactive for several hours: ${username} has no commits for ${mInactiveHours} hours.`;
        inactivityRec = `Please resume commit activity on the repository as soon as possible to avoid project delay.`;
      } else if (repoDoc.inactiveHours >= 72) {
        inactivitySev = "CRITICAL";
        inactivityMsg = `🔴 Repo Inactivity: Repository ${repoFullName} has been inactive for a long period (${repoDoc.inactiveHours} hours).`;
        inactivityRec = `Please coordinate with the team to push updates to the repository immediately.`;
      } else if (repoDoc.inactiveHours >= 6) {
        inactivitySev = "WARNING";
        inactivityMsg = `🟡 Repo Inactivity: Repository ${repoFullName} has been inactive for several hours (${repoDoc.inactiveHours} hours).`;
        inactivityRec = `Please push a commit or coordinate with team members to ensure progress.`;
      } else {
        inactivitySev = "INFO";
        inactivityMsg = `🟢 Repository recently refreshed. Normal activity for ${username}.`;
        inactivityRec = `Maintain regular coding activity to keep the repository up to date.`;
      }

      candidateAlerts.INACTIVITY.push({
        severity: inactivitySev,
        message: inactivityMsg,
        recommendation: inactivityRec,
        githubUsername: username,
        memberEmail: email,
        memberName: username,
        inactiveHours: mInactiveHours === 9999 ? 0 : mInactiveHours,
        lastCommitTime: m.lastActivityAt,
        teamId,
        metric: mInactiveHours
      });

      // B. DEADLINE
      const pendingTasks = (m.tasks || []).filter(t => (t.status || "").toUpperCase() !== "DONE");
      const overdueTasks = (m.tasks || []).filter(t => (t.status || "").toUpperCase() !== "DONE" && t.dueDate && new Date(t.dueDate) < now);

      let deadlineSev = "INFO";
      let deadlineMsg = `🟢 Deadline Check: ${username} has no overdue tasks.`;
      let deadlineRec = `No overdue tasks. Continue tracking task completion deadlines.`;

      if (overdueTasks.length > 1) {
        deadlineSev = "CRITICAL";
        deadlineMsg = `🔴 High Delivery Risk: ${username} has ${overdueTasks.length} overdue task(s) in this sprint.`;
        deadlineRec = `You have multiple overdue tasks in the current sprint. Please complete them immediately or request assistance.`;
      } else if (overdueTasks.length === 1) {
        deadlineSev = "WARNING";
        deadlineMsg = `⚠️ Deadline Alert: ${username} has 1 overdue task in this sprint.`;
        deadlineRec = `You have an overdue task in this sprint. Please update the task status or adjust the due date.`;
      }

      candidateAlerts.DEADLINE.push({
        severity: deadlineSev,
        message: deadlineMsg,
        recommendation: deadlineRec,
        githubUsername: username,
        memberEmail: email,
        memberName: username,
        inactiveHours: mInactiveHours === 9999 ? 0 : mInactiveHours,
        lastCommitTime: m.lastActivityAt,
        teamId,
        metric: overdueTasks.length
      });

      // C. WORKLOAD
      let workloadSev = "INFO";
      let workloadMsg = `🟢 Workload Normal: ${username} has normal workload distribution.`;
      let workloadRec = `Keep monitoring tasks to maintain balanced work distribution.`;
      const commitsCount = m.commits7d || m.commitsThisWeek || 0;

      if (pendingTasks.length >= 5) {
        workloadSev = "CRITICAL";
        workloadMsg = `⚡ Serious workload imbalance: ${username} has a heavy task load (${pendingTasks.length} pending tasks).`;
        workloadRec = `Workload imbalance detected with 5+ pending tasks. Please coordinate with the Team Leader to reallocate some tasks.`;
      } else if (pendingTasks.length >= 3) {
        workloadSev = "WARNING";
        workloadMsg = `⚡ Workload Warning: ${username} is carrying a heavy task load (${pendingTasks.length} pending tasks).`;
        workloadRec = `Heavy task workload detected. Please review assignments to prevent burnout.`;
      } else if (totalCommits7d > 5 && (commitsCount / totalCommits7d) > 0.7) {
        workloadSev = "WARNING";
        workloadMsg = `⚡ Workload Concentrated: ${username} contributed ${( (commitsCount / totalCommits7d) * 100 ).toFixed(0)}% of the team's commits.`;
        workloadRec = `Concentrated commit activity detected. Please review assignments to ensure even workload distribution.`;
      }

      candidateAlerts.WORKLOAD.push({
        severity: workloadSev,
        message: workloadMsg,
        recommendation: workloadRec,
        githubUsername: username,
        memberEmail: email,
        memberName: username,
        inactiveHours: mInactiveHours === 9999 ? 0 : mInactiveHours,
        lastCommitTime: m.lastActivityAt,
        teamId,
        metric: pendingTasks.length
      });

      // D. QUALITY
      let qualitySev = "INFO";
      let qualityMsg = `🟢 Quality Check: ${username}'s recent contributions align with repository guidelines.`;
      let qualityRec = `Code quality and velocity align with team requirements. Keep up the good work!`;

      if (commitsCount === 0 && mInactiveHours < 24) {
        qualitySev = "WARNING";
        qualityMsg = `📈 Velocity Warning: Low contributor activity. ${username} is active but has 0 commits in the last 7 days.`;
        qualityRec = `Very low velocity detected. Please push outstanding changes and align with the sprint plan.`;
      } else if (totalCommits7d <= 2) {
        qualitySev = "WARNING";
        qualityMsg = `📈 Slow development progress: Repository has very low overall activity (${totalCommits7d} commit(s) in the last 7 days).`;
        qualityRec = `Slow development progress detected. Please sync with the team to increase momentum.`;
      }

      candidateAlerts.QUALITY.push({
        severity: qualitySev,
        message: qualityMsg,
        recommendation: qualityRec,
        githubUsername: username,
        memberEmail: email,
        memberName: username,
        inactiveHours: mInactiveHours === 9999 ? 0 : mInactiveHours,
        lastCommitTime: m.lastActivityAt,
        teamId,
        metric: commitsCount
      });

      // E. DEPENDENCY
      let dependencySev = "INFO";
      let dependencyMsg = `🟢 Dependency Clean: ${username} has no blocked task dependencies.`;
      let dependencyRec = `No blocked task dependencies detected.`;

      if (pendingTasks.length > 0 && commitsCount === 0) {
        dependencySev = "WARNING";
        dependencyMsg = `🔗 Dependency Alert: Check if ${username} is blocked by pending upstream task dependencies.`;
        dependencyRec = `Blocked upstream tasks or zero commit progress with pending tasks. Please verify dependencies with your team.`;
      }

      candidateAlerts.DEPENDENCY.push({
        severity: dependencySev,
        message: dependencyMsg,
        recommendation: dependencyRec,
        githubUsername: username,
        memberEmail: email,
        memberName: username,
        inactiveHours: mInactiveHours === 9999 ? 0 : mInactiveHours,
        lastCommitTime: m.lastActivityAt,
        teamId,
        metric: pendingTasks.length
      });
    }
  }

  const severityScores = { CRITICAL: 3, WARNING: 2, INFO: 1 };
  const alertTypes = ['INACTIVITY', 'DEADLINE', 'WORKLOAD', 'QUALITY', 'DEPENDENCY'];
  const activeAlertKeys = [];

  for (const type of alertTypes) {
    const candidates = candidateAlerts[type];
    if (candidates.length === 0) continue;

    // Find the candidate with the highest severity score
    candidates.sort((a, b) => {
      const scoreA = severityScores[a.severity] || 1;
      const scoreB = severityScores[b.severity] || 1;
      if (scoreA !== scoreB) {
        return scoreB - scoreA;
      }
      return (b.metric || 0) - (a.metric || 0); // Tie-breaker: worst metric first
    });

    const worst = candidates[0];

    // Check if there is an existing active alert for this repoFullName and type
    const existing = await Alert.findOne({
      repoFullName: new RegExp(`^${escapeRegExp(repoFullName)}$`, "i"),
      type,
      isActive: true
    });

    if (existing) {
      const shouldResetNotification = existing.githubUsername !== worst.githubUsername || existing.severity !== worst.severity;
      const updateData = {
        severity: worst.severity,
        message: worst.message,
        recommendation: worst.recommendation,
        githubUsername: worst.githubUsername || "",
        memberName: worst.memberName || "",
        memberEmail: worst.memberEmail || "",
        inactiveHours: worst.inactiveHours || 0,
        lastCommitTime: worst.lastCommitTime || null,
        teamId: worst.teamId || existing.teamId,
        resolvedAt: null,
        createdAt: now
      };

      if (shouldResetNotification) {
        updateData.notifiedCount = 0;
        updateData.lastNotifiedAt = null;
      }

      await Alert.updateOne({ _id: existing._id }, { $set: updateData });
      activeAlertKeys.push(existing._id);
    } else {
      const newAlert = await Alert.create({
        owner: repoDoc.user,
        teamId: worst.teamId || (teamsDocList[0]?._id),
        repoFullName,
        githubUsername: worst.githubUsername || "",
        memberName: worst.memberName || "",
        memberEmail: worst.memberEmail || "",
        type,
        severity: worst.severity,
        message: worst.message,
        recommendation: worst.recommendation,
        inactiveHours: worst.inactiveHours || 0,
        lastCommitTime: worst.lastCommitTime || null,
        isActive: true,
        resolvedAt: null,
        createdAt: now
      });
      activeAlertKeys.push(newAlert._id);
    }
  }

  // Deactivate any other active alerts for this repository that are not part of the current active alerts
  await Alert.deleteMany({
    repoFullName: new RegExp(`^${escapeRegExp(repoFullName)}$`, "i"),
    _id: { $nin: activeAlertKeys }
  });
}

// Retain wrapper function for backward compatibility
async function generateDynamicAlerts(repoDoc, teamDoc) {
  await generateDynamicAlertsForRepo(repoDoc, [teamDoc]);
}


// ✅ Scan all user repositories/teams and run sync in background
async function runAlertScan() {
  console.log("⏳ [CRON] Running global synchronization and alert scan...");
  try {
    const repos = await Repository.find({});
    for (const repoDoc of repos) {
      await syncRepositoryAndTeams(repoDoc.owner, repoDoc.repo, repoDoc.user, true);
    }
    console.log("✅ [CRON] Global sync and alert scan finished.");
  } catch (err) {
    console.error("❌ [CRON] Global scan crashed:", err.message);
  }
}

module.exports = {
  getLastCommitTime,
  getMemberCommitsThisWeek,
  getMemberLastCommitTime,
  verifyRepoExists,
  syncRepositoryAndTeams,
  generateDynamicAlerts,
  generateDynamicAlertsForRepo,
  runAlertScan
};
