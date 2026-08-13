const axios = require("axios");
const Team = require("../models/Team");
const Repository = require("../models/Repository");

// Helper function to call Gemini API with model fallback
async function callGemini(prompt, apiKey) {
  const models = ["gemini-2.5-flash", "gemini-1.5-flash"];
  let lastError = null;

  for (const model of models) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
      const response = await axios.post(
        url,
        {
          contents: [
            {
              parts: [
                { text: prompt }
              ]
            }
          ],
          generationConfig: {
            responseMimeType: "application/json"
          }
        },
        {
          headers: { "Content-Type": "application/json" },
          timeout: 10000
        }
      );

      if (response.data?.candidates?.[0]?.content?.parts?.[0]?.text) {
        return JSON.parse(response.data.candidates[0].content.parts[0].text);
      }
    } catch (err) {
      console.warn(`[AI Controller] Failed with model ${model}:`, err.message);
      lastError = err;
    }
  }
  throw lastError || new Error("Failed to call Gemini API");
}

// Highly dynamic fallback logic using actual DB metrics, factoring in commits and task completions
function generateSimulatedResponse(repoName, inactiveHours, commitCount, contributors, status, teamDoc, repoDoc, totalTasks = 0, doneTasks = 0, overdueTasks = 0) {
  const busFactorRisk = teamDoc?.analytics?.busFactorRisk || "LOW";
  
  // Dynamic risk calculation
  let calculatedRiskScore = 10; // baseline
  if (inactiveHours > 24) calculatedRiskScore += 10;
  if (inactiveHours > 72) calculatedRiskScore += 15;
  if (commitCount < 5) calculatedRiskScore += 20;
  else if (commitCount < 15) calculatedRiskScore += 10;
  if (contributors === 0) calculatedRiskScore += 30;
  else if (contributors === 1) calculatedRiskScore += 10;
  if (busFactorRisk === "HIGH") calculatedRiskScore += 15;
  else if (busFactorRisk === "MED") calculatedRiskScore += 5;
  if (status === "RISK") calculatedRiskScore += 10;

  // Task metrics impact
  if (totalTasks > 0) {
    const pendingRate = (totalTasks - doneTasks) / totalTasks; // 0 to 1
    calculatedRiskScore += Math.floor(pendingRate * 20); // up to 20 points
  }
  calculatedRiskScore += overdueTasks * 10; // 10 points per overdue task

  calculatedRiskScore = Math.min(100, Math.max(0, calculatedRiskScore));
  
  let riskLevel = "Low";
  if (calculatedRiskScore > 65) riskLevel = "High";
  else if (calculatedRiskScore > 35) riskLevel = "Medium";

  const calculatedHealthScore = Math.max(0, 100 - calculatedRiskScore);

  const insights = [];
  
  // Insight 1: Activity & Overdue Tasks (Focus on truth)
  if (overdueTasks > 0) {
    insights.push(`We have ${overdueTasks} overdue sprint task(s) past their deadline.`);
  } else if (inactiveHours >= 48) {
    insights.push(`Development is silent with no commits on '${repoName}' for ${Math.round(inactiveHours)} hours.`);
  } else {
    insights.push(`Repository activity is healthy with regular, fresh code commits.`);
  }

  // Insight 2: Contributor & Distribution (Focus on truth)
  if (busFactorRisk === "HIGH" || contributors === 1) {
    insights.push(`Bus factor risk is high as codebase knowledge is concentrated on a single developer.`);
  } else if (busFactorRisk === "MED") {
    insights.push(`Workload is slightly uneven, suggesting potential contributor bottlenecks.`);
  } else {
    insights.push(`Repository contributions are well-distributed across ${contributors} active members.`);
  }

  // Recommendations (2 items)
  const recommendations = [];
  if (overdueTasks > 0) {
    recommendations.push("Prioritize unblocking and resolving currently overdue tasks immediately.");
  } else if (inactiveHours >= 24) {
    recommendations.push("Schedule a team sync to identify blockers and resume code updates.");
  } else {
    recommendations.push("Review open pull requests to maintain development rhythm.");
  }

  if (busFactorRisk === "HIGH" || contributors === 1) {
    recommendations.push("Introduce pair programming to share component knowledge.");
  } else if (commitCount < (teamDoc?.members?.length || 2) * 2) {
    recommendations.push("Align on weekly commit milestones to improve overall momentum.");
  } else {
    recommendations.push("Keep commits small and modular to simplify codebase tracking.");
  }

  // Sprint task (1 item)
  const sprintTasks = [];
  if (overdueTasks > 0) {
    sprintTasks.push("Re-evaluate deadlines and update status for all overdue tasks.");
  } else if (inactiveHours >= 24) {
    sprintTasks.push("Push a small documentation patch or code update to keep repository active.");
  } else {
    sprintTasks.push("Conduct a structured team code review on active sprint features.");
  }

  return {
    riskScore: calculatedRiskScore,
    riskLevel,
    healthScore: calculatedHealthScore,
    insights: insights.slice(0, 2),
    recommendations: recommendations.slice(0, 2),
    sprintTasks: sprintTasks.slice(0, 1),
    healthTrend: calculatedHealthScore >= 70 ? "Stable" : "Declining",
    maintenancePriority: calculatedRiskScore >= 60 ? "High" : calculatedRiskScore >= 30 ? "Medium" : "Low"
  };
}

exports.getRecommendations = async (req, res) => {
  try {
    const { repoName, inactiveHours, commitCount, contributors, status } = req.body;
    const apiKey = process.env.GEMINI_API_KEY;

    // Look up detailed Team and Repository details in MongoDB
    const teamDoc = await Team.findOne({ name: new RegExp(`^${repoName}$`, "i"), userId: req.user.id }).lean();
    let repoDoc = null;
    if (teamDoc && teamDoc.repoFullName) {
      const [owner, repo] = teamDoc.repoFullName.split("/");
      repoDoc = await Repository.findOne({ user: req.user.id, owner: new RegExp(`^${owner}$`, "i"), repo: new RegExp(`^${repo}$`, "i") }).lean();
    }

    const memberContributions = teamDoc?.members?.map(m => `${m.githubUsername}: ${m.commits7d || 0} commits`) || [];
    const recentMessages = repoDoc?.recentCommits?.map(c => `${c.author}: ${c.message}`).slice(0, 5) || [];

    // Compute task metrics from MongoDB
    let totalTasksCount = 0;
    let doneTasksCount = 0;
    let overdueTasksCount = 0;
    const now = new Date();

    if (teamDoc && teamDoc.members) {
      for (const m of teamDoc.members) {
        if (m.tasks) {
          for (const t of m.tasks) {
            totalTasksCount++;
            const statusVal = (t.status || "PENDING").toUpperCase();
            if (statusVal === "DONE") {
              doneTasksCount++;
            }
            const due = t.dueDate ? new Date(t.dueDate) : null;
            if (due && statusVal !== "DONE" && due < now) {
              overdueTasksCount++;
            }
          }
        }
      }
    }

    if (!apiKey || apiKey === "your_gemini_api_key_here") {
      console.log("[AI Controller] No valid GEMINI_API_KEY found, returning simulated response.");
      const mockResult = generateSimulatedResponse(repoName, inactiveHours, commitCount, contributors, status, teamDoc, repoDoc, totalTasksCount, doneTasksCount, overdueTasksCount);
      return res.json({ success: true, ...mockResult });
    }

    const prompt = `You are a senior software engineering productivity analyst. Analyze GitHub repository metrics and sprint tasks data, and return structured JSON with risk score, health score, insights, recommendations, and sprint tasks. Keep output concise, professional, and easy to read.
    
    CRITICAL: Overall health score and risk score MUST factor in commit counts, repository inactivity, and team task completion status. Deduct points from health score (and add points to risk score) if task completion rate is low or if there are overdue tasks past their deadline.
    
    CRITICAL: Frame all insights, recommendations, and sprint tasks DIRECTLY to the team members as a collaborative self-improvement guide. Use inclusive and team-action-oriented language (e.g. "We should align on...", "Let's focus on...", "Team members should...") instead of directing instructions to a team leader or manager (do NOT say "The leader should assign...", "Follow up with members to...").

    CRITICAL: 
    1. The "insights" list MUST have EXACTLY 2 items.
    2. The "recommendations" list MUST have EXACTLY 2 items.
    3. The "sprintTasks" list MUST have EXACTLY 1 item.
    4. Each item in these lists MUST be a single, short sentence under 12 words. No wordy or verbose text. They must be true and strictly supported by the actual input metrics.

    Guidelines:
    - Insights: Focus 1 on task progress/inactivity, Focus 2 on contributor participation/distribution.
    - Recommendations: Concrete actionable advice to improve team velocity or balance workloads.
    - SprintTasks: Exactly one main task for this sprint (e.g. "Unblock overdue tickets" or "Push code update").

    Input metrics:
    - Team Name: ${teamDoc?.name || repoName}
    - Connected Repository: ${teamDoc?.repoFullName || "N/A"}
    - Inactive Hours: ${inactiveHours}
    - Commit Count (last 7 days): ${commitCount}
    - Contributors: ${contributors}
    - Current Status: ${status}
    - Member Activity Details: ${JSON.stringify(memberContributions)}
    - Recent Commits: ${JSON.stringify(recentMessages)}
    - Health Status: ${teamDoc?.analytics?.healthStatus || "GOOD"}
    - Bus Factor Risk: ${teamDoc?.analytics?.busFactorRisk || "LOW"}
    - Team Suggestions: ${JSON.stringify(teamDoc?.analytics?.suggestions || [])}
    - Total Tasks: ${totalTasksCount}
    - Completed Tasks: ${doneTasksCount}
    - Overdue Tasks: ${overdueTasksCount}
    - Task Completion Rate: ${totalTasksCount > 0 ? ((doneTasksCount / totalTasksCount) * 100).toFixed(0) + "%" : "100%"}
 
    Return exactly the following JSON structure:
    {
      "riskScore": 75,
      "riskLevel": "High",
      "healthScore": 62,
      "insights": [
        "Insight line 1",
        "Insight line 2"
      ],
      "recommendations": [
        "Recommendation line 1",
        "Recommendation line 2"
      ],
      "sprintTasks": [
        "Sprint task line 1"
      ],
      "healthTrend": "Declining",
      "maintenancePriority": "High"
    }
    `;

    const aiResult = await callGemini(prompt, apiKey);
    return res.json({ success: true, ...aiResult });

  } catch (error) {
    console.error("[AI Controller] Error generating recommendations:", error.message);
    const fallbackResult = generateSimulatedResponse(
      req.body.repoName,
      req.body.inactiveHours,
      req.body.commitCount,
      req.body.contributors,
      req.body.status,
      teamDoc,
      repoDoc,
      totalTasksCount,
      doneTasksCount,
      overdueTasksCount
    );
    return res.json({ success: true, ...fallbackResult });
  }
};
