const express = require("express");
const router = express.Router();
const mongoose = require("mongoose");
const { sendActionEmail } = require("../services/mailer");
const Alert = require("../models/Alerts");
const Repository = require("../models/Repository");
const auth = require("../middlewares/authMiddleware");
const { cleanupOrphanedRecords } = require("../utils/dbCleanup");

function escapeRegExp(string) {
  return string.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * GET /api/alerts
 * Query:
 *  - active=true|false (default true)
 *  - teamId=<teamObjectId> (optional)
 *  - type=INACTIVITY|DEADLINE|WORKLOAD|QUALITY|DEPENDENCY (optional)
 */
router.get("/", auth, async (req, res) => {
  try {
    // Run database self-healing cleanup of orphaned records first
    await cleanupOrphanedRecords(req.user.id);

    const onlyActive = String(req.query.active || "true") === "true";
    const teamId = req.query.teamId || null;
    const type = req.query.type || null;

    // Fetch active repositories first
    const activeRepos = await Repository.find({ user: req.user.id });

    // Sync all repos in parallel (only fetches GitHub if stale)
    const { syncRepositoryAndTeams } = require("../services/githubService");
    await Promise.all(
      activeRepos.map(async (r) => {
        try {
          await syncRepositoryAndTeams(r.owner, r.repo, req.user.id, false);
        } catch (e) {
          console.error(`Failed to sync repo ${r.owner}/${r.repo} during alert load:`, e.message);
        }
      })
    );

    // Fetch refreshed active repos list
    const refreshedActiveRepos = await Repository.find({ user: req.user.id }).lean();
    const activeRepoRegexes = refreshedActiveRepos.map(r => new RegExp(`^${escapeRegExp(r.owner)}/${escapeRegExp(r.repo)}$`, "i"));

    // If no active repos exist, return empty data
    if (activeRepoRegexes.length === 0) {
      return res.json({
        success: true,
        alerts: [],
        counts: { active: 0, critical: 0, warning: 0 },
        byType: {}
      });
    }

    // ✅ Base filter (owner + optional team)
    const baseFilter = { owner: req.user.id };
    if (teamId) {
      const Team = require("../models/Team");
      const teamDoc = await Team.findById(teamId).lean();
      if (teamDoc) {
        baseFilter.repoFullName = new RegExp(`^${escapeRegExp(teamDoc.repoFullName)}$`, "i");
      } else {
        baseFilter.teamId = teamId;
      }
    }

    // Filter to active repositories only
    const activeFilter = { ...baseFilter, isActive: true, repoFullName: { $in: activeRepoRegexes } };
    const listFilter = { ...baseFilter, repoFullName: { $in: activeRepoRegexes } };
    if (onlyActive) listFilter.isActive = true;
    if (type) listFilter.type = type;

    // Fetch and deduplicate active alerts in memory (and clean up DB)
    const allActiveAlertsRaw = await Alert.find(activeFilter).sort({ createdAt: -1 }).lean();
    const uniqueActiveAlerts = [];
    const seenActiveKeys = new Set();
    const duplicateActiveIds = [];

    for (const a of allActiveAlertsRaw) {
      const key = `${String(a.repoFullName || "").toLowerCase()}|${String(a.type || "").toUpperCase()}`;
      if (seenActiveKeys.has(key)) {
        duplicateActiveIds.push(a._id);
      } else {
        seenActiveKeys.add(key);
        uniqueActiveAlerts.push(a);
      }
    }

    if (duplicateActiveIds.length > 0) {
      Alert.deleteMany({ _id: { $in: duplicateActiveIds } }).catch(e => console.error("Failed to delete duplicates:", e));
    }

    // Compute counts from unique active alerts
    const active = uniqueActiveAlerts.length;
    let critical = 0;
    let warning = 0;
    const byType = {};

    uniqueActiveAlerts.forEach(a => {
      const sev = String(a.severity || "").toUpperCase();
      if (sev === "CRITICAL") critical++;
      else if (sev === "WARNING") warning++;

      const typeKey = String(a.type || "").toUpperCase();
      byType[typeKey] = (byType[typeKey] || 0) + 1;
    });

    const counts = { active, critical, warning };

    // Get final alerts list for UI
    let alerts = [];
    if (onlyActive) {
      let filtered = uniqueActiveAlerts;
      if (type) {
        filtered = filtered.filter(a => String(a.type || "").toUpperCase() === type.toUpperCase());
      }
      alerts = filtered.slice(0, 100);
    } else {
      const rawList = await Alert.find(listFilter).sort({ createdAt: -1 }).limit(200).lean();
      const seenKeys = new Set();
      const duplicateIds = [];
      const uniqueList = [];
      for (const a of rawList) {
        const key = `${String(a.repoFullName || "").toLowerCase()}|${String(a.type || "").toUpperCase()}|${a.isActive}`;
        if (seenKeys.has(key)) {
          duplicateIds.push(a._id);
        } else {
          seenKeys.add(key);
          uniqueList.push(a);
        }
      }
      if (duplicateIds.length > 0) {
        Alert.deleteMany({ _id: { $in: duplicateIds } }).catch(e => console.error("Failed to delete duplicates:", e));
      }
      alerts = uniqueList.slice(0, 100);
    }

    // Map each alert to include its corresponding repoId
    const repoMap = {};
    refreshedActiveRepos.forEach(r => {
      repoMap[`${r.owner}/${r.repo}`.toLowerCase()] = r._id;
    });

    const enrichedAlerts = alerts.map(a => ({
      ...a,
      repoId: repoMap[String(a.repoFullName || "").toLowerCase()] || null
    }));

    return res.json({ success: true, alerts: enrichedAlerts, counts, byType });
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: "Failed to fetch alerts",
      error: err.message,
    });
  }
});



router.post("/:id/notify", auth, async (req, res) => {
  try {
    const alertId = req.params.id;
    const { message, email, recordOnly } = req.body;
    console.log(`[alertRoutes.js] POST /:id/notify hit. alertId: ${alertId}, email: ${email}, recordOnly: ${recordOnly}`);

    let alert;
    if (!mongoose.Types.ObjectId.isValid(alertId)) {
      // Check if it is a dynamic deadline alert format: DEADLINE-username-teamId
      const parts = alertId.split("-");
      if (parts[0] === "DEADLINE" && parts[1] && parts[2]) {
        const username = parts[1];
        const teamId = parts[2];

        const Team = require("../models/Team");
        const teamDoc = await Team.findById(teamId).lean();
        if (!teamDoc) {
          console.warn(`[alertRoutes.js] Team not found for dynamic alert: ${teamId}`);
          return res.status(404).json({
            success: false,
            message: "Team not found for dynamic alert",
          });
        }

        const member = teamDoc.members?.find(m => String(m.githubUsername || "").trim().toLowerCase() === username.trim().toLowerCase());
        if (!member) {
          console.warn(`[alertRoutes.js] Member ${username} not found in team ${teamId}`);
          return res.status(404).json({
            success: false,
            message: "Member not found in team",
          });
        }

        const now = new Date();
        const overdueTasks = (member.tasks || []).filter(t => (t.status || "").toUpperCase() !== "DONE" && t.dueDate && new Date(t.dueDate) < now);
        
        const severity = overdueTasks.length > 1 ? "CRITICAL" : "WARNING";
        const title = overdueTasks.length > 1 ? "High Delivery Risk" : "Deadline Alert";
        const msg = overdueTasks.length > 1
          ? `🔴 High Delivery Risk: ${username} has ${overdueTasks.length} overdue task(s) in this sprint.`
          : `⚠️ Deadline Alert: ${username} has 1 overdue task in this sprint.`;
        const recommendation = overdueTasks.length > 1
          ? `You have multiple overdue tasks in the current sprint. Please complete them immediately or request assistance.`
          : `You have an overdue task in this sprint. Please update the task status or adjust the due date.`;

        // Check if there is already an active deadline alert for this repo and user
        const existing = await Alert.findOne({
          owner: req.user.id,
          teamId,
          repoFullName: new RegExp(`^${escapeRegExp(teamDoc.repoFullName)}$`, "i"),
          githubUsername: new RegExp(`^${escapeRegExp(username)}$`, "i"),
          type: "DEADLINE",
          isActive: true
        });

        if (existing) {
          alert = existing;
          // Sync changes if any
          alert.severity = severity;
          alert.message = msg;
          alert.recommendation = recommendation;
          if (email) alert.memberEmail = email;
          else if (!alert.memberEmail) alert.memberEmail = member.email || "";
          await alert.save();
          console.log(`[alertRoutes.js] Dynamic Alert updated: ${alert._id}`);
        } else {
          alert = await Alert.create({
            owner: req.user.id,
            teamId,
            repoFullName: teamDoc.repoFullName,
            githubUsername: username,
            memberName: username,
            memberEmail: email || member.email || "",
            type: "DEADLINE",
            severity,
            message: msg,
            recommendation,
            isActive: true,
            resolvedAt: null,
            createdAt: now
          });
          console.log(`[alertRoutes.js] Dynamic Alert created: ${alert._id}`);
        }
      } else {
        console.warn(`[alertRoutes.js] Invalid Alert ID format: ${alertId}`);
        return res.status(400).json({
          success: false,
          message: "Invalid Alert ID format",
        });
      }
    } else {
      alert = await Alert.findOne({
        _id: alertId,
        owner: req.user.id,
        isActive: true,
      });

      if (!alert) {
        console.warn(`[alertRoutes.js] Alert not found: ${alertId}`);
        return res.status(404).json({
          success: false,
          message: "Alert not found",
        });
      }
      console.log(`[alertRoutes.js] Static Alert retrieved: ${alert._id}`);
    }

    const emailRecipient = email || alert.memberEmail;
    console.log(`[alertRoutes.js] Recipient resolved to: ${emailRecipient}`);

    if (!recordOnly) {
      if (!emailRecipient) {
        console.warn(`[alertRoutes.js] No email address found for alert notification.`);
        return res.status(400).json({
          success: false,
          message: "No email found for this team member",
        });
      }

      const memberName = alert.memberName || alert.githubUsername || "Team Member";
      const recommendation = alert.recommendation || "Please review the repository and resolve any outstanding issues.";
      const emailSubject = "SprintIQ Alert Notification – Repository Activity";
      
      const emailHtml = `
        <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px;">
          <p>Hello ${memberName},</p>
          <p>SprintIQ has detected an issue related to your assigned repository.</p>
          <p><b>Repository:</b><br/>${alert.repoFullName}</p>
          <p><b>Alert Type:</b><br/>${alert.severity}</p>
          <p><b>Reason:</b><br/>${alert.message}</p>
          <p><b>Recommended Action:</b><br/>${recommendation}</p>
          <p>Please review the repository and take the necessary action as soon as possible.</p>
          <p>Regards,</p>
          <p><b>SprintIQ Team Leader Dashboard</b></p>
        </div>
      `;

      const plainText = `Hello ${memberName},

SprintIQ has detected an issue related to your assigned repository.

Repository:
${alert.repoFullName}

Alert Type:
${alert.severity}

Reason:
${alert.message}

Recommended Action:
${recommendation}

Please review the repository and take the necessary action as soon as possible.

Regards,

SprintIQ Team Leader Dashboard`;

      console.log(`[alertRoutes.js] Invoking sendActionEmail for recipient: ${emailRecipient}`);
      await sendActionEmail({
        to: emailRecipient,
        subject: emailSubject,
        html: emailHtml,
        plainText,
        templateParams: {
          repo_name: alert.repoFullName,
          username: alert.githubUsername,
          inactive_hours: alert.inactiveHours,
          recommendation,
          alert_type: alert.severity,
          reason: alert.message
        },
      });
      console.log(`[alertRoutes.js] Email successfully sent by mailer service to: ${emailRecipient}`);
    } else {
      console.log(`[alertRoutes.js] recordOnly flag is true. Skipping actual mail send.`);
    }

    // ✅ update notification tracking
    if (emailRecipient) alert.memberEmail = emailRecipient;
    alert.notifiedCount = (alert.notifiedCount || 0) + 1;
    alert.lastNotifiedAt = new Date();
    await alert.save();
    console.log(`[alertRoutes.js] Updated notify stats for Alert ${alert._id}. count: ${alert.notifiedCount}`);

    // ✅ sync the updated email address back to Team member array
    if (emailRecipient && alert.teamId && alert.githubUsername) {
      try {
        const Team = require("../models/Team");
        await Team.updateOne(
          {
            _id: alert.teamId,
            "members.githubUsername": new RegExp(`^${escapeRegExp(alert.githubUsername)}$`, "i"),
          },
          {
            $set: { "members.$.email": emailRecipient.trim().toLowerCase() },
          }
        );
        console.log(`[alertRoutes.js] Synced member email ${emailRecipient} to Team ${alert.teamId}`);
      } catch (err) {
        console.error("❌ Failed to sync email update to Team members:", err.message);
      }
    }

    return res.json({ success: true, message: "Notification logged/sent successfully" });
  } catch (err) {
    console.error("❌ Email send failed in alertRoutes:", err);
    return res.status(500).json({
      success: false,
      message: `Email failed: ${err.message}`,
      error: err.message,
    });
  }
});

module.exports = router;
