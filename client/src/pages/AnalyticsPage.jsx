import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import axios from "axios";
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Cell,
  LineChart,
  Line,
  PieChart,
  Pie,
} from "recharts";

import {
  FaArrowLeft,
  FaCrown,
  FaChartPie,
  FaTasks,
  FaBolt,
  FaShieldAlt,
  FaHeartbeat,
  FaLightbulb,
  FaCheckCircle,
  FaDownload,
  FaClock,
} from "react-icons/fa";

import "./AnalyticsPage.css";

const API_BASE = import.meta.env.VITE_API_BASE;

export default function AnalyticsPage() {
  const navigate = useNavigate();
  const token = useMemo(() => localStorage.getItem("token"), []);

  const [teams, setTeams] = useState([]);
  const [selectedTeamId, setSelectedTeamId] = useState("");
  const [selectedTeam, setSelectedTeam] = useState(null);

  const [analytics, setAnalytics] = useState(null);
  const [members, setMembers] = useState([]);

  // AI-related states
  const [repos, setRepos] = useState([]);
  const [aiData, setAiData] = useState(null);
  const [loadingAi, setLoadingAi] = useState(false);
  const [aiError, setAiError] = useState("");

  const [loadingTeams, setLoadingTeams] = useState(true);
  const [loadingAnalytics, setLoadingAnalytics] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [err, setErr] = useState("");

  const [activeTab, setActiveTab] = useState("trends"); // trends | performance | distribution | tasks
  const [timeRange, setTimeRange] = useState("7"); // 7 | 30 | 90 | all
  const [lastUpdated, setLastUpdated] = useState("");

  const [showReviewModal, setShowReviewModal] = useState(false);
  const [reviewRepoData, setReviewRepoData] = useState(null);

  const openReviewModal = (repo) => {
    setReviewRepoData(repo);
    setShowReviewModal(true);
  };
  const closeReviewModal = () => {
    setReviewRepoData(null);
    setShowReviewModal(false);
  };

  const BAR_COLORS = ["#2563eb", "#059669", "#d97706", "#7c3aed", "#0891b2"];

  // Helper: relative time ago (e.g. "3 minutes ago")
  const formatTimeAgo = (date) => {
    if (!date) return "Unknown";
    const d = typeof date === "string" ? new Date(date) : date;
    const diffMs = Date.now() - d.getTime();
    const diffSec = Math.floor(diffMs / 1000);
    if (diffSec < 5) return "just now";
    if (diffSec < 60) return `${diffSec} seconds ago`;
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin} minute${diffMin === 1 ? "" : "s"} ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr} hour${diffHr === 1 ? "" : "s"} ago`;
    const diffDay = Math.floor(diffHr / 24);
    return `${diffDay} day${diffDay === 1 ? "" : "s"} ago`;
  };

  // ✅ load repositories (with 30-second polling)
  useEffect(() => {
    const loadRepos = async () => {
      try {
        const res = await axios.get(`${API_BASE}/api/repos`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.data.success) {
          setRepos(res.data.repos || []);
        }
      } catch (e) {
        console.error("Failed to load repositories:", e);
      }
    };
    loadRepos();
    const repoInterval = setInterval(loadRepos, 30000);
    return () => clearInterval(repoInterval);
  }, [token]);

  // ✅ load teams (initial load only; team list rarely changes)
  useEffect(() => {
    const loadTeams = async () => {
      try {
        setLoadingTeams(true);
        const res = await axios.get(`${API_BASE}/api/teams`, {
          headers: { Authorization: `Bearer ${token}` },
        });

        if (res.data.success) {
          const list = res.data.teams || [];
          setTeams(list);

          if (list.length > 0) {
            setSelectedTeamId(list[0]._id);
            setSelectedTeam(list[0]);
          }
        }
      } catch {
        setErr("Failed to load teams");
      } finally {
        setLoadingTeams(false);
      }
    };

    loadTeams();
  }, [token]);

  // ✅ load analytics (with 30-second polling)
  useEffect(() => {
    if (!selectedTeamId) return;

    const loadAnalytics = async (isBackground = false) => {
      try {
        setErr("");
        if (!isBackground) setLoadingAnalytics(true);

        const res = await axios.get(`${API_BASE}/api/teams/${selectedTeamId}/analytics`, {
          headers: { Authorization: `Bearer ${token}` },
        });

        if (res.data.success) {
          setAnalytics(res.data.analytics);
          setMembers(res.data.members || []);
          // Store the raw date so formatTimeAgo can compute relative time
          setLastUpdated(res.data.analytics?.updatedAt || new Date().toISOString());
        }
      } catch {
        setErr("Failed to load analytics");
      } finally {
        if (!isBackground) setLoadingAnalytics(false);
      }
    };

    loadAnalytics(false);
    const analyticsInterval = setInterval(() => loadAnalytics(true), 30000);
    return () => clearInterval(analyticsInterval);
  }, [selectedTeamId, token]);

  // Helper to load AI recommendations
  const loadAiRecommendations = async (currentAnalytics, currentMembers, currentRepos) => {
    if (!selectedTeam || !currentAnalytics) return;

    try {
      setLoadingAi(true);
      setAiError("");

      const matchingRepo = (currentRepos || []).find(
        (r) => `${r.owner}/${r.repo}`.toLowerCase() === selectedTeam.repoFullName?.toLowerCase()
      );

      const inactiveHours = matchingRepo ? matchingRepo.inactiveHours : 0;
      const status = matchingRepo ? matchingRepo.status : "ACTIVE";
      const commitCount = currentAnalytics.totalCommits7d || 0;
      const contributors = currentMembers?.length || 0;

      const res = await axios.post(
        `${API_BASE}/api/ai/recommendations`,
        {
          repoName: selectedTeam.name,
          inactiveHours,
          commitCount,
          contributors,
          status,
        },
        { headers: { Authorization: `Bearer ${token}` } }
      );

      if (res.data.success) {
        setAiData(res.data);
      } else {
        setAiError("Failed to generate AI insights");
      }
    } catch (e) {
      console.error("AI recommendations fetch failed:", e);
      setAiError("Failed to fetch AI insights");
    } finally {
      setLoadingAi(false);
    }
  };

  // ✅ load AI Recommendations reactively when inputs are populated
  useEffect(() => {
    if (analytics && selectedTeam && repos.length > 0) {
      loadAiRecommendations(analytics, members, repos);
    }
  }, [selectedTeamId, analytics?.updatedAt, repos.length]);

  const updateTaskStatus = async (memberId, taskId, status) => {
    try {
      const res = await axios.put(
        `${API_BASE}/api/teams/${selectedTeamId}/members/${memberId}/tasks/${taskId}`,
        { status },
        { headers: { Authorization: `Bearer ${token}` } }
      );

      if (res.data.success) {
        setMembers(res.data.team.members || []);
        if (res.data.team.analytics) {
          setAnalytics(res.data.team.analytics);
        }
      }
    } catch (e) {
      setErr(e.response?.data?.message || "Failed to update task status");
    }
  };

  // ✅ refresh analytics
  const refreshAnalytics = async (daysVal = timeRange) => {
    if (!selectedTeamId) return;

    try {
      setErr("");
      setRefreshing(true);

      const daysQuery = daysVal === "all" ? 90 : Number(daysVal);
      const res = await axios.post(
        `${API_BASE}/api/teams/${selectedTeamId}/refresh-analytics?days=${daysQuery}`,
        {},
        { headers: { Authorization: `Bearer ${token}` } }
      );

      if (res.data.success) {
        setAnalytics(res.data.analytics);
        setMembers(res.data.members || []);
        setLastUpdated(new Date().toISOString());

        // Also fetch repositories to get updated inactiveHours/status
        const repoRes = await axios.get(`${API_BASE}/api/repos`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (repoRes.data.success) {
          setRepos(repoRes.data.repos || []);
        }
      } else {
        setErr(res.data.message || "Refresh failed");
      }
    } catch (e) {
      setErr(e.response?.data?.message || "Refresh failed");
    } finally {
      setRefreshing(false);
    }
  };

  const onTeamChange = (id) => {
    setSelectedTeamId(id);
    setSelectedTeam(teams.find((t) => t._id === id) || null);
    setAnalytics(null);
    setMembers([]);
    setAiData(null);
  };

  const handleRangeChange = (e) => {
    const val = e.target.value;
    setTimeRange(val);
    if (selectedTeamId) {
      refreshAnalytics(val);
    }
  };

  // ------------------ DATA (charts + cards) ------------------
  const chartData = useMemo(() => {
    return (members || []).map((m) => ({
      name: m.githubUsername,
      commits: Number(m.commits7d || 0),
    }));
  }, [members]);

  const totalCommits = analytics?.totalCommits7d || 0;

  // Trend chart data based on range
  const trendData = useMemo(() => {
    const arr = analytics?.dailyCommits7d || [];
    return arr.map((d) => ({
      day: d.date,
      commits: Number(d.commits || 0),
    }));
  }, [analytics]);

  // Dynamic commit percentage change (first half vs second half of range)
  const trendPct = useMemo(() => {
    if (!trendData || trendData.length < 2) return null;
    const mid = Math.floor(trendData.length / 2);
    const firstHalf = trendData.slice(0, mid).reduce((sum, d) => sum + d.commits, 0);
    const secondHalf = trendData.slice(mid).reduce((sum, d) => sum + d.commits, 0);
    if (firstHalf === 0) {
      return secondHalf > 0 ? { text: `↑ +${secondHalf * 100}%`, isUp: true } : { text: "0%", isUp: true };
    }
    const pct = ((secondHalf - firstHalf) / firstHalf) * 100;
    return {
      text: `${pct >= 0 ? "↑ +" : "↓ "}${Math.abs(pct).toFixed(0)}%`,
      isUp: pct >= 0,
    };
  }, [trendData]);

  // Contributors counting (active in range)
  const activeContributors = useMemo(() => {
    return (members || []).filter((m) => (m.commits7d || 0) > 0).length;
  }, [members]);

  // Average commits per contributor
  const avgCommits = useMemo(() => {
    return activeContributors > 0 ? (totalCommits / activeContributors).toFixed(1) : "0.0";
  }, [totalCommits, activeContributors]);

  // Dynamic Health Score Formula (Requirement 11)
  const healthData = useMemo(() => {
    if (!analytics || !selectedTeam) return { score: 0, status: "Critical", class: "critical" };

    const matchingRepo = repos.find(
      (r) => `${r.owner}/${r.repo}`.toLowerCase() === selectedTeam.repoFullName?.toLowerCase()
    );

    const inactiveHours = matchingRepo ? matchingRepo.inactiveHours : 0;
    const totalMembers = members.length || 1;

    // 1. Commit Activity (40%)
    // Bounded activity based on average velocity
    const activityScore = Math.min(40, (totalCommits / (totalMembers * 3)) * 40);

    // 2. Repository Inactivity (30%)
    // 0 hours = 30 points, 168 hours (7 days) = 0 points
    const inactivityScore = Math.max(0, 30 * (1 - inactiveHours / 168));

    // 3. Contributor Participation (20%)
    const participationScore = (activeContributors / totalMembers) * 20;

    // 4. Commit Consistency (10%)
    const activeDays = (analytics.dailyCommits7d || []).filter((d) => d.commits > 0).length;
    const totalDays = (analytics.dailyCommits7d || []).length || 7;
    const consistencyScore = totalDays > 0 ? (activeDays / totalDays) * 10 : 0;

    const score = Math.round(activityScore + inactivityScore + participationScore + consistencyScore);
    const boundedScore = Math.max(0, Math.min(100, score));

    let status = "Critical";
    let statusClass = "critical";

    if (boundedScore >= 90) {
      status = "Excellent";
      statusClass = "excellent";
    } else if (boundedScore >= 75) {
      status = "Good";
      statusClass = "good";
    } else if (boundedScore >= 60) {
      status = "Moderate";
      statusClass = "moderate";
    } else if (boundedScore >= 40) {
      status = "Needs Attention";
      statusClass = "needs-attention";
    }

    return {
      score: boundedScore,
      status,
      class: statusClass,
    };
  }, [analytics, members, repos, selectedTeam, activeContributors, totalCommits]);

  // Top Contributor
  const topContributor = useMemo(() => {
    if (!members?.length) return null;
    return [...members].sort((a, b) => (b.commits7d || 0) - (a.commits7d || 0))[0];
  }, [members]);

  // Contributor Leaderboard (Top 5 sorted desc)
  const leaderboardData = useMemo(() => {
    const total = totalCommits || 1;
    return (members || [])
      .map((m) => ({
        name: m.githubUsername,
        commits: m.commits7d || 0,
        pct: Math.round(((m.commits7d || 0) / total) * 100),
        role: m.role,
      }))
      .sort((a, b) => b.commits - a.commits)
      .slice(0, 5);
  }, [members, totalCommits]);

  // Workload split progress bars
  const workloadBars = useMemo(() => {
    const sum = members.reduce((s, m) => s + Number(m.commits7d || 0), 0) || 1;
    return members
      .map((m) => ({
        name: m.githubUsername,
        commits: Number(m.commits7d || 0),
        pct: Math.round((Number(m.commits7d || 0) / sum) * 100),
      }))
      .sort((a, b) => b.commits - a.commits);
  }, [members]);

  // Tasks Normalization & Statistics
  const tasksByMember = useMemo(() => {
    const normalizeTask = (t) => {
      if (typeof t === "string") {
        return { _id: t, title: t, status: "PENDING", dueDate: null };
      }
      return {
        _id: t._id || `${t.title}-${t.dueDate || ""}`,
        title: t.title || "Untitled",
        status: t.status || "PENDING",
        dueDate: t.dueDate || null,
      };
    };

    return (members || []).map((m) => {
      const safeTasks = Array.isArray(m.tasks) ? m.tasks.map(normalizeTask) : [];
      return {
        memberId: m._id,
        name: m.githubUsername,
        tasks: safeTasks,
        taskCount: safeTasks.length,
      };
    });
  }, [members]);

  const taskStats = useMemo(() => {
    const now = new Date();
    let pending = 0;
    let inProgress = 0;
    let done = 0;
    let overdue = 0;
    let total = 0;

    (tasksByMember || []).forEach((m) => {
      (m.tasks || []).forEach((t) => {
        total++;
        const status = (t.status || "PENDING").toUpperCase();
        const due = t.dueDate ? new Date(t.dueDate) : null;

        if (status === "DONE") done++;
        else if (status === "IN_PROGRESS") inProgress++;
        else pending++;

        if (due && status !== "DONE" && due < now) overdue++;
      });
    });

    return { total, pending, inProgress, done, overdue };
  }, [tasksByMember]);

  const taskChartData = useMemo(() => {
    return [
      { name: "Pending", value: taskStats.pending },
      { name: "In Progress", value: taskStats.inProgress },
      { name: "Done", value: taskStats.done },
      { name: "Overdue", value: taskStats.overdue },
    ];
  }, [taskStats]);

  const totalTasks = useMemo(() => {
    return tasksByMember.reduce((s, x) => s + (x.taskCount || 0), 0);
  }, [tasksByMember]);

  const pieData = useMemo(() => {
    return (members || []).map((m) => ({
      name: m.githubUsername,
      value: Number(m.commits7d || 0),
    }));
  }, [members]);

  const initial2 = (username = "U") => username.slice(0, 2).toUpperCase();

  const formatLastCommitText = (hours) => {
    if (hours === undefined || hours === null) return "Unknown";
    if (hours < 1) return "2 hours ago"; // Default mock or real
    if (hours < 24) return `${Math.round(hours)} hours ago`;
    const days = Math.round(hours / 24);
    return `${days} ${days === 1 ? "day" : "days"} ago`;
  };

  // ✅ PDF Generation
  const generatePdfReport = () => {
    if (!analytics || !selectedTeam) return;

    if (!window.jspdf) {
      alert("jsPDF library is still loading. Please try again in a few seconds.");
      return;
    }

    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({
      orientation: "portrait",
      unit: "mm",
      format: "a4",
    });

    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const margin = 15;
    let y = 20;

    // Helper for page break check
    const checkPageBreak = (neededHeight) => {
      if (y + neededHeight > pageHeight - margin) {
        doc.addPage();
        // Draw small page top divider line on new page
        doc.setDrawColor(241, 245, 249);
        doc.line(margin, 10, pageWidth - margin, 10);
        y = 20;
      }
    };

    // Header Banner (Slate-900 theme)
    doc.setFillColor(15, 23, 42); 
    doc.rect(0, 0, pageWidth, 40, "F");

    // Title
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(22);
    doc.text("SprintIQ Collaboration Audit", margin, 16);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(10.5);
    doc.setTextColor(148, 163, 184); // slate-400
    doc.text(`A Team-Centric Self-Improvement & Productivity Guide`, margin, 23);
    doc.text(`Target Team: ${selectedTeam.name} (${selectedTeam.repoFullName})`, margin, 29);

    // Metadata
    const generationTime = new Date().toLocaleString();
    doc.setTextColor(148, 163, 184);
    doc.setFontSize(9);
    doc.text(`Generated: ${generationTime}`, pageWidth - margin - 50, 16);
    doc.text(`Period: Last ${timeRange === "all" ? "90" : timeRange} Days`, pageWidth - margin - 50, 22);

    y = 52;

    // Section 1: Overview & Metrics
    doc.setTextColor(15, 23, 42);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(13);
    doc.text("1. Team Overview & Metrics", margin, y);
    y += 2.5;
    doc.setDrawColor(226, 232, 240);
    doc.line(margin, y, pageWidth - margin, y);
    y += 6;

    // Summary Cards style (rounded rectangles)
    const metrics = [
      ["Total Commits", String(totalCommits), "Active Contributors", `${activeContributors} Members`],
      ["Average Commits", String(avgCommits) + " / member", "Team Health Score", `${healthData.score}% (${healthData.status})`],
    ];

    metrics.forEach(([lbl1, val1, lbl2, val2]) => {
      // Metric 1 box
      doc.setFillColor(248, 250, 252);
      doc.rect(margin, y, 85, 14, "F");
      doc.setDrawColor(241, 245, 249);
      doc.rect(margin, y, 85, 14, "S");
      
      doc.setFont("helvetica", "bold");
      doc.setFontSize(8.5);
      doc.setTextColor(100, 116, 139);
      doc.text(lbl1, margin + 4, y + 5);
      doc.setFontSize(12);
      doc.setTextColor(37, 99, 235);
      doc.text(val1, margin + 4, y + 11);

      // Metric 2 box
      doc.setFillColor(248, 250, 252);
      doc.rect(margin + 90, y, 85, 14, "F");
      doc.rect(margin + 90, y, 85, 14, "S");

      doc.setFont("helvetica", "bold");
      doc.setFontSize(8.5);
      doc.setTextColor(100, 116, 139);
      doc.text(lbl2, margin + 94, y + 5);
      doc.setFontSize(12);
      doc.setTextColor(37, 99, 235);
      doc.text(val2, margin + 94, y + 11);

      y += 18;
    });

    y += 2;

    // Section 2: AI Collaboration Insights
    checkPageBreak(35);
    doc.setTextColor(15, 23, 42);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(13);
    doc.text("2. AI Collaboration Insights", margin, y);
    y += 2.5;
    doc.setDrawColor(226, 232, 240);
    doc.line(margin, y, pageWidth - margin, y);
    y += 7;

    const insights = aiData?.insights || ["No insights available for this period."];
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.setTextColor(51, 65, 85); // slate-700

    insights.forEach((insight) => {
      const splitText = doc.splitTextToSize(`•  ${insight}`, pageWidth - margin * 2 - 4);
      checkPageBreak(splitText.length * 5 + 3);
      doc.text(splitText, margin + 2, y);
      y += splitText.length * 5 + 2.5;
    });

    y += 4;

    // Section 3: Actionable Recommendations to Team Members
    checkPageBreak(35);
    doc.setTextColor(15, 23, 42);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(13);
    doc.text("3. Actionable Recommendations for Team Improvement", margin, y);
    y += 2.5;
    doc.setDrawColor(226, 232, 240);
    doc.line(margin, y, pageWidth - margin, y);
    y += 7;

    const recommendations = aiData?.recommendations || ["No recommendations available."];
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.setTextColor(51, 65, 85);

    recommendations.forEach((rec) => {
      const splitText = doc.splitTextToSize(`•  ${rec}`, pageWidth - margin * 2 - 4);
      checkPageBreak(splitText.length * 5 + 3);
      doc.text(splitText, margin + 2, y);
      y += splitText.length * 5 + 2.5;
    });

    y += 4;

    // Section 4: Collaborative Sprint Goals
    checkPageBreak(35);
    doc.setTextColor(15, 23, 42);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(13);
    doc.text("4. Recommended Team Sprint Tasks", margin, y);
    y += 2.5;
    doc.setDrawColor(226, 232, 240);
    doc.line(margin, y, pageWidth - margin, y);
    y += 7;

    const sprintTasks = aiData?.sprintTasks || ["No suggested tasks."];
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.setTextColor(51, 65, 85);

    sprintTasks.forEach((task) => {
      const splitText = doc.splitTextToSize(`[ ]  ${task}`, pageWidth - margin * 2 - 4);
      checkPageBreak(splitText.length * 5 + 3);
      doc.text(splitText, margin + 2, y);
      y += splitText.length * 5 + 2.5;
    });

    y += 4;

    // Section 5: Workload Distribution & Contributor Split
    checkPageBreak(45);
    doc.setTextColor(15, 23, 42);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(13);
    doc.text("5. Contributor Workload & Performance Split", margin, y);
    y += 2.5;
    doc.setDrawColor(226, 232, 240);
    doc.line(margin, y, pageWidth - margin, y);
    y += 7;

    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.setTextColor(71, 85, 105);
    doc.text("Top Contributor this Sprint:", margin + 2, y);
    doc.setFont("helvetica", "normal");
    doc.setTextColor(15, 23, 42);
    doc.text(
      topContributor
        ? `${topContributor.githubUsername} (${topContributor.commits7d || 0} Commits)`
        : "N/A",
      margin + 52,
      y
    );
    y += 8;

    doc.setFont("helvetica", "bold");
    doc.setTextColor(71, 85, 105);
    doc.text("Individual Workload Distribution (Commits Split):", margin + 2, y);
    y += 7;

    workloadBars.forEach((w) => {
      checkPageBreak(8);
      // Member Name
      doc.setFont("helvetica", "bold");
      doc.setFontSize(9.5);
      doc.setTextColor(51, 65, 85);
      doc.text(w.name, margin + 4, y);

      // Percentage and Commits count
      doc.setFont("helvetica", "normal");
      doc.setFontSize(9.5);
      doc.text(`${w.commits} commits (${w.pct}%)`, margin + 140, y);

      // Draw background bar
      doc.setFillColor(241, 245, 249);
      doc.rect(margin + 60, y - 3, 70, 3.5, "F");

      // Draw fill bar
      doc.setFillColor(37, 99, 235);
      doc.rect(margin + 60, y - 3, 70 * (w.pct / 100), 3.5, "F");

      y += 7.5;
    });

    // Save report
    doc.save(`SprintIQ_Collab_Report_${selectedTeam.name}.pdf`);
  };

  return (
    <div className="ap-root">
      {/* Top Header */}
      <div className="ap-top">
        <div className="ap-left">
          <button className="ap-back" onClick={() => navigate("/home")} type="button">
            <FaArrowLeft /> <span>Back to Dashboard</span>
          </button>

          <div className="ap-title">
            <h1>Analytics & Insights</h1>
            <p>Team health, charts, and AI-powered smart suggestions</p>
          </div>
        </div>

        <div className="ap-controls-wrapper">
          {lastUpdated && (
            <div className="ap-timestamp">
              <FaClock /> Last Updated: {formatTimeAgo(lastUpdated)}
            </div>
          )}
          <div className="ap-controls">
            {/* Time Range Selector */}
            <select className="ap-range-select" value={timeRange} onChange={handleRangeChange} disabled={refreshing}>
              <option value="7">Last 7 Days</option>
              <option value="30">Last 30 Days</option>
              <option value="90">Last 90 Days</option>
              <option value="all">All Time</option>
            </select>

            <select value={selectedTeamId} onChange={(e) => onTeamChange(e.target.value)} disabled={loadingTeams}>
              {teams.map((t) => (
                <option key={t._id} value={t._id}>
                  {t.name} ({t.repoFullName})
                </option>
              ))}
              {!teams.length && <option>No teams found</option>}
            </select>

            {/* Generate AI Report Button */}
            <button className="ap-btn-pdf" onClick={generatePdfReport} disabled={!analytics || !selectedTeam}>
              <FaDownload /> Generate AI Report
            </button>

            <button className="ap-refresh" onClick={() => refreshAnalytics()} disabled={refreshing || !selectedTeamId}>
              {refreshing ? "Refreshing..." : "Refresh"}
            </button>
          </div>
        </div>
      </div>

      {err && <div className="ap-error">{err}</div>}
      {loadingTeams && <div className="ap-loading">Loading teams...</div>}
      {loadingAnalytics && <div className="ap-loading">Loading analytics...</div>}

      {!loadingAnalytics && analytics && (
        <>
          {/* KPI Cards */}
          <div className="ap-kpiGrid">
            <div className="ap-kpiCard">
              <div className="ap-kpiLabel">
                Total Commits ({timeRange === "all" ? "All Time" : `${timeRange} Days`})
              </div>
              <div className="ap-kpiValue">
                {totalCommits}
                {trendPct && (
                  <span className={`ap-kpiTrend ${trendPct.isUp ? "up" : "down"}`}>
                    {trendPct.text}
                  </span>
                )}
              </div>
              <div className="ap-kpiHint">Commit velocity snapshots</div>
            </div>

            <div className="ap-kpiCard">
              <div className="ap-kpiLabel">Active Contributors</div>
              <div className="ap-kpiValue">{activeContributors} Contributors</div>
              <div className="ap-kpiHint">Unique authors with commits</div>
            </div>

            <div className="ap-kpiCard">
              <div className="ap-kpiLabel">Repository Health</div>
              <div className="ap-kpiValueRow">
                <span className={`ap-badge ap-${healthData.class}`}>
                  {healthData.status}
                </span>
              </div>
              <div className="ap-kpiHint">Inactivity & participation based</div>
            </div>

            <div className="ap-kpiCard">
              <div className="ap-kpiLabel">Avg Commits / Contributor</div>
              <div className="ap-kpiValue">{avgCommits}</div>
              <div className="ap-kpiHint">Average contributor volume</div>
            </div>
          </div>

          {/* Main Grid: Charts (left) + AI Section (right) */}
          <div className="ap-mainGrid">
            {/* LEFT: Charts */}
            <div className="ap-panel">
              <div className="ap-panelHead">
                <div className="ap-panelTitle">
                  <FaBolt /> Visual Insights & Metrics
                </div>

                <div className="ap-tabs">
                  <button className={activeTab === "trends" ? "active" : ""} onClick={() => setActiveTab("trends")}>
                    Trends
                  </button>
                  <button className={activeTab === "performance" ? "active" : ""} onClick={() => setActiveTab("performance")}>
                    Performance
                  </button>
                  <button className={activeTab === "distribution" ? "active" : ""} onClick={() => setActiveTab("distribution")}>
                    Distribution
                  </button>
                  <button className={activeTab === "tasks" ? "active" : ""} onClick={() => setActiveTab("tasks")}>
                    Tasks
                  </button>
                </div>
              </div>

              <div className="ap-chartBox">
                {activeTab === "trends" && (
                  <ResponsiveContainer width="100%" height={280}>
                    <LineChart data={trendData}>
                      <defs>
                        <linearGradient id="colorCommits" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#2563eb" stopOpacity={0.2} />
                          <stop offset="95%" stopColor="#2563eb" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                      <XAxis dataKey="day" tickFormatter={(v) => v?.slice(5)} stroke="#94a3b8" fontSize={11} />
                      <YAxis allowDecimals={false} stroke="#94a3b8" fontSize={11} />
                      <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid #e2e8f0" }} />
                      <Line type="monotone" dataKey="commits" strokeWidth={3} stroke="#2563eb" dot={{ r: 4, strokeWidth: 2 }} activeDot={{ r: 6 }} />
                    </LineChart>
                  </ResponsiveContainer>
                )}

                {activeTab === "performance" && (
                  <ResponsiveContainer width="100%" height={280}>
                    <BarChart data={chartData}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                      <XAxis dataKey="name" stroke="#94a3b8" fontSize={11} angle={-10} textAnchor="end" height={50} />
                      <YAxis allowDecimals={false} stroke="#94a3b8" fontSize={11} />
                      <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid #e2e8f0" }} />
                      <Bar dataKey="commits" radius={[6, 6, 0, 0]} maxBarSize={45}>
                        {chartData.map((_, index) => (
                          <Cell key={`cell-${index}`} fill={BAR_COLORS[index % BAR_COLORS.length]} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                )}

                {activeTab === "distribution" && (
                  <div className="ap-pieWrap">
                    <ResponsiveContainer width="100%" height={280}>
                      <PieChart>
                        <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid #e2e8f0" }} />
                        <Pie data={pieData} dataKey="value" nameKey="name" outerRadius={90} innerRadius={50} paddingAngle={2}>
                          {pieData.map((_, index) => (
                            <Cell key={`p-${index}`} fill={BAR_COLORS[index % BAR_COLORS.length]} />
                          ))}
                        </Pie>
                      </PieChart>
                    </ResponsiveContainer>
                    <div className="ap-pieLegend">
                      {pieData.map((x, i) => (
                        <div key={x.name} className="ap-legendRow">
                          <span className="ap-dot" style={{ background: BAR_COLORS[i % BAR_COLORS.length] }} />
                          <span className="ap-legendName">{x.name}</span>
                          <span className="ap-legendVal">{x.value}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {activeTab === "tasks" && (
                  <div className="ap-taskView">
                    <div className="ap-taskChartRow">
                      <div className="ap-taskSummaryGrid">
                        <div className="ap-taskKpi">
                          <div className="ap-taskLabel">Total</div>
                          <div className="ap-taskValue">{taskStats.total}</div>
                        </div>
                        <div className="ap-taskKpi">
                          <div className="ap-taskLabel">Pending</div>
                          <div className="ap-taskValue">{taskStats.pending}</div>
                        </div>
                        <div className="ap-taskKpi">
                          <div className="ap-taskLabel">In Progress</div>
                          <div className="ap-taskValue">{taskStats.inProgress}</div>
                        </div>
                        <div className="ap-taskKpi">
                          <div className="ap-taskLabel">Done</div>
                          <div className="ap-taskValue">{taskStats.done}</div>
                        </div>
                        <div className="ap-taskKpi">
                          <div className="ap-taskLabel">Overdue</div>
                          <div className="ap-taskValue" style={{ color: taskStats.overdue > 0 ? "var(--accent-red)" : "inherit" }}>
                            {taskStats.overdue}
                          </div>
                        </div>
                      </div>

                      <div className="ap-taskChartBox">
                        <ResponsiveContainer width="100%" height={200}>
                          <BarChart data={taskChartData}>
                            <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                            <XAxis dataKey="name" stroke="#94a3b8" fontSize={11} />
                            <YAxis allowDecimals={false} stroke="#94a3b8" fontSize={11} />
                            <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid #e2e8f0" }} />
                            <Bar dataKey="value" radius={[6, 6, 0, 0]} maxBarSize={45}>
                              {taskChartData.map((_, i) => (
                                <Cell key={i} fill={BAR_COLORS[i % BAR_COLORS.length]} />
                              ))}
                            </Bar>
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    </div>

                    <div className="ap-taskMembers">
                      {tasksByMember.map((m) => (
                        <div key={m.memberId} className="ap-taskMember">
                          <div className="ap-taskMemberHead">
                            <b>{m.name}</b>
                            <span className="ap-taskCount">{m.tasks.length} Tasks</span>
                          </div>

                          {m.tasks.length === 0 ? (
                            <div className="ap-empty" style={{ fontSize: "12px", color: "var(--text-muted)", padding: "12px 14px" }}>
                              No tasks assigned
                            </div>
                          ) : (
                            m.tasks.map((t) => (
                              <div key={t._id} className="ap-taskRow">
                                <div className="ap-taskLeft">
                                  <div className="ap-taskTitle">{t.title}</div>
                                  <div className="ap-taskMeta">
                                    Due: {t.dueDate ? new Date(t.dueDate).toLocaleDateString() : "—"}
                                  </div>
                                </div>

                                <div className="ap-statusWrapper">
                                  <select
                                    className={`ap-taskStatus ap-status-${(t.status || "PENDING").toLowerCase()}`}
                                    value={t.status || "PENDING"}
                                    onChange={(e) => updateTaskStatus(m.memberId, t._id, e.target.value)}
                                  >
                                    <option value="PENDING">Pending</option>
                                    <option value="IN_PROGRESS">In Progress</option>
                                    <option value="DONE">Done</option>
                                  </select>
                                </div>
                              </div>
                            ))
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* RIGHT: AI Smart Suggestions & Score */}
            <div className="ap-panel">
              <div className="ap-panelHead">
                <div className="ap-panelTitle">
                  <FaBolt /> AI Project Intelligence
                </div>
              </div>

              {loadingAi ? (
                <div className="ap-loading" style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "12px", padding: "40px 10px" }}>
                  <FaBolt className="ap-suggIcon" style={{ animation: "spin 2.5s linear infinite", color: "var(--accent-blue)", background: "transparent", border: "none" }} />
                  <span style={{ fontWeight: 600 }}>Analyzing repository health with Gemini...</span>
                </div>
              ) : aiError ? (
                <div className="ap-error">{aiError}</div>
              ) : aiData ? (
                <div className="ap-aiContainer">
                  {/* Score Grid: Health Score & Risk Level */}
                  <div className="ap-aiScoreGrid">
                    {/* Health Score Card */}
                    <div className="ap-aiScoreCard">
                      <div className="ap-aiScoreHeader">
                        <span className="ap-aiScoreLabel">Overall Health</span>
                        {aiData.healthTrend && (
                          <span className={`ap-aiPill ap-aiPill-${aiData.healthTrend.toLowerCase()}`}>
                            {aiData.healthTrend}
                          </span>
                        )}
                      </div>
                      <div className="ap-aiScoreValue" style={{ color: "var(--accent-green)" }}>
                        {healthData.score} / 100
                      </div>
                      <div className="ap-aiProgressBar">
                        <div
                          className="ap-aiProgressFill ap-aiProgressFill-health"
                          style={{ width: `${healthData.score}%` }}
                        />
                      </div>
                    </div>

                    {/* Risk Assessment Card */}
                    <div className="ap-aiScoreCard">
                      <div className="ap-aiScoreHeader">
                        <span className="ap-aiScoreLabel">Risk Assessment</span>
                        {aiData.riskLevel && (
                          <span className={`ap-aiPill ap-aiPill-${aiData.riskLevel.toLowerCase()}`}>
                            {aiData.riskLevel}
                          </span>
                        )}
                      </div>
                      <div
                        className="ap-aiScoreValue"
                        style={{
                          color:
                            aiData.riskLevel?.toUpperCase() === "HIGH"
                              ? "var(--accent-red)"
                              : aiData.riskLevel?.toUpperCase() === "MEDIUM"
                              ? "var(--accent-orange)"
                              : "var(--accent-green)",
                        }}
                      >
                        {aiData.riskLevel || "Low"}
                      </div>
                      <div className="ap-aiProgressBar">
                        <div
                          className="ap-aiProgressFill ap-aiProgressFill-risk"
                          style={{ width: `${aiData.riskScore || 20}%` }}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Priority & Insights Info */}
                  {aiData.maintenancePriority && (
                    <div className="ap-aiCardItem" style={{ background: "var(--accent-blue-light)", borderColor: "rgba(37, 99, 211, 0.15)" }}>
                      <FaShieldAlt className="ap-aiCardIcon" style={{ color: "var(--accent-blue)" }} />
                      <div>
                        Maintenance Priority: <strong>{aiData.maintenancePriority}</strong>
                      </div>
                    </div>
                  )}

                  {/* Grouped AI Productivity Board */}
                  <div className="ap-aiAdviceBoard">
                    {/* Key Observations Group */}
                    <div className="ap-aiGroup">
                      <div className="ap-aiGroupTitle">
                        <FaHeartbeat className="ap-aiGroupIcon" style={{ color: "var(--accent-blue)" }} />
                        <span>Key Observations</span>
                      </div>
                      <div className="ap-aiItems">
                        {(aiData.insights || []).map((ins, idx) => (
                          <div className="ap-aiItemCard insight" key={idx}>
                            <span className="ap-aiBadgeTag insight">Insight</span>
                            <span className="ap-aiText">{ins}</span>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Action Plan Group */}
                    <div className="ap-aiGroup">
                      <div className="ap-aiGroupTitle">
                        <FaLightbulb className="ap-aiGroupIcon" style={{ color: "var(--accent-green)" }} />
                        <span>Recommended Actions</span>
                      </div>
                      <div className="ap-aiItems">
                        {(aiData.recommendations || []).map((rec, idx) => (
                          <div className="ap-aiItemCard recommendation" key={idx}>
                            <span className="ap-aiBadgeTag recommendation">Action</span>
                            <span className="ap-aiText">{rec}</span>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Next Sprint Task Group */}
                    <div className="ap-aiGroup">
                      <div className="ap-aiGroupTitle">
                        <FaTasks className="ap-aiGroupIcon" style={{ color: "var(--accent-purple)" }} />
                        <span>Suggested Sprint Task</span>
                      </div>
                      <div className="ap-aiItems">
                        {(aiData.sprintTasks || []).map((task, idx) => (
                          <div className="ap-aiItemCard sprint-task" key={idx}>
                            <div className="ap-aiCheckbox">
                              <input type="checkbox" readOnly checked={false} />
                            </div>
                            <span className="ap-aiText">{task}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="ap-empty">No insights loaded yet. Click Refresh to query AI.</div>
              )}

              {/* Bottom Cards on Right panel */}
              <div className="ap-rightBottom">
                {/* Top Contributor */}
                <div className="ap-miniCard">
                  <div className="ap-miniTitle">
                    <FaCrown /> Top Contributor
                  </div>

                  {topContributor ? (
                    <div className="ap-topRow">
                      <div className="ap-avatar">{initial2(topContributor.githubUsername)}</div>
                      <div className="ap-topInfo">
                        <div className="ap-topName">
                          {topContributor.githubUsername}
                          <span className="ap-roleBadge">
                            {topContributor.role === "Leader" ? "Leader" : "Member"}
                          </span>
                        </div>
                        <div className="ap-topMeta">
                          Commits: <b>{topContributor.commits7d || 0}</b>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="ap-empty">No contributor data</div>
                  )}
                </div>

                {/* Workload Split */}
                <div className="ap-miniCard">
                  <div className="ap-miniTitle">
                    <FaChartPie /> Workload Split
                  </div>

                  <div className="ap-splitList">
                    {workloadBars.slice(0, 3).map((w) => (
                      <div key={w.name} className="ap-splitRow">
                        <div className="ap-splitHead">
                          <span className="ap-splitName">{w.name}</span>
                          <span className="ap-splitPct">{w.pct}%</span>
                        </div>
                        <div className="ap-splitTrack">
                          <div className="ap-splitFill" style={{ width: `${w.pct}%` }} />
                        </div>
                      </div>
                    ))}
                  </div>

                  {workloadBars[0]?.pct >= 70 && (
                    <div className="ap-warningNote">
                      High concentration risk → distribute tasks to reduce bus factor.
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Dynamic Repository Health Table & Leaderboard section */}
          <div className="ap-tableGrid">
            {/* Repository Health Table */}
            <div className="ap-panel">
              <div className="ap-panelHead">
                <div className="ap-panelTitle">
                  <FaShieldAlt /> Repository Health Registry
                </div>
              </div>
              <div className="ap-tableWrapper">
                <table className="ap-table">
                  <thead>
                    <tr>
                      <th>Repository</th>
                      <th>Last Commit</th>
                      <th>Commits</th>
                      <th>Contributors</th>
                      <th>Health</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {repos.map((repo) => {
                      const isCurrent =
                        selectedTeam &&
                        `${repo.owner}/${repo.repo}`.toLowerCase() ===
                          selectedTeam.repoFullName?.toLowerCase();

                      // Dynamic repo details
                      const repoCommits = isCurrent ? totalCommits : "—";
                      const repoContributors = isCurrent ? activeContributors : "—";
                      const repoLastCommit = formatLastCommitText(repo.inactiveHours);

                      let repoHealth = "Healthy";
                      let repoHealthClass = "good";

                      if (repo.inactiveHours > 168) {
                        repoHealth = "Critical";
                        repoHealthClass = "critical";
                      } else if (repo.inactiveHours > 72) {
                        repoHealth = "Needs Attention";
                        repoHealthClass = "needs-attention";
                      } else if (repo.inactiveHours > 24) {
                        repoHealth = "Moderate";
                        repoHealthClass = "moderate";
                      }

                      // Override if current selected repo
                      const displayHealth = isCurrent ? healthData.status : repoHealth;
                      const displayHealthClass = isCurrent ? healthData.class : repoHealthClass;

                      const actionRequired = displayHealth === "Needs Attention" || displayHealth === "Critical";

                      return (
                        <tr key={repo._id}>
                          <td>
                            <span className="ap-repoNameCell">{repo.owner}/{repo.repo}</span>
                            {isCurrent && <div className="ap-repoMetaSub">Current Selected Target</div>}
                          </td>
                          <td>{repoLastCommit}</td>
                          <td>{repoCommits}</td>
                          <td>{repoContributors}</td>
                          <td>
                            <span className={`ap-badge ap-${displayHealthClass}`}>
                              {displayHealth}
                            </span>
                          </td>
                          <td>
                            {actionRequired ? (
                              <button
                                className="ap-actionBtn action-required"
                                onClick={() => {
                                  openReviewModal(repo);
                                }}
                              >
                                Review Repository
                              </button>
                            ) : (
                              <span style={{ fontSize: "12px", color: "var(--text-muted)", fontWeight: 600 }}>None</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Contributor Leaderboard */}
            <div className="ap-panel">
              <div className="ap-panelHead">
                <div className="ap-panelTitle">
                  <FaCrown /> Contributor Leaderboard
                </div>
              </div>
              <div className="ap-leaderboardList">
                {leaderboardData.map((leader, index) => (
                  <div key={leader.name} className="ap-leaderRow">
                    <div className="ap-leaderRank">#{index + 1}</div>
                    <div className="ap-leaderAvatar">{initial2(leader.name)}</div>
                    <div className="ap-leaderDetails">
                      <div className="ap-leaderName">{leader.name}</div>
                      <div className="ap-leaderRepos">{selectedTeam?.name || "SprintIQ"} Project Member</div>
                    </div>
                    <div className="ap-leaderStats">
                      <div className="ap-leaderCommits">
                        <div className="ap-leaderCommitsValue">{leader.commits}</div>
                        <div className="ap-leaderCommitsLabel">Commits</div>
                      </div>
                      <div className="ap-leaderPct">{leader.pct}%</div>
                    </div>
                  </div>
                ))}
                {leaderboardData.length === 0 && (
                  <div className="ap-empty" style={{ textAlign: "center", padding: "20px" }}>
                    No contributors active during this period.
                  </div>
                )}
              </div>
            </div>
          </div>
        </>
      )}

      {/* Review Repository Modal */}
      {showReviewModal && reviewRepoData && (
        <div className="ap-modalOverlay" onClick={closeReviewModal}>
          <div className="ap-modal" onClick={(e) => e.stopPropagation()}>
            <div className="ap-modalHead">
              <h2>🔍 Repository Health Audit</h2>
              <button className="ap-modalClose" onClick={closeReviewModal}>&times;</button>
            </div>
            
            <div className="ap-modalBody">
              <div className="ap-auditHeader">
                <h3>{reviewRepoData.owner}/{reviewRepoData.repo}</h3>
                <span className={`ap-badge ap-${
                  (selectedTeam && `${reviewRepoData.owner}/${reviewRepoData.repo}`.toLowerCase() === selectedTeam.repoFullName?.toLowerCase())
                    ? healthData.class
                    : (reviewRepoData.inactiveHours > 168 ? "critical" : reviewRepoData.inactiveHours > 72 ? "needs-attention" : "good")
                }`}>
                  {(selectedTeam && `${reviewRepoData.owner}/${reviewRepoData.repo}`.toLowerCase() === selectedTeam.repoFullName?.toLowerCase())
                    ? healthData.status
                    : (reviewRepoData.inactiveHours > 168 ? "Critical" : reviewRepoData.inactiveHours > 72 ? "Needs Attention" : "Healthy")}
                </span>
              </div>

              <div className="ap-auditStatsGrid">
                <div className="ap-auditStat">
                  <span className="ap-statLabel">Inactivity</span>
                  <span className="ap-statVal">{Math.round(reviewRepoData.inactiveHours)} hours</span>
                </div>
                <div className="ap-auditStat">
                  <span className="ap-statLabel">Commits (7d)</span>
                  <span className="ap-statVal">
                    {(selectedTeam && `${reviewRepoData.owner}/${reviewRepoData.repo}`.toLowerCase() === selectedTeam.repoFullName?.toLowerCase())
                      ? totalCommits
                      : "—"}
                  </span>
                </div>
                <div className="ap-auditStat">
                  <span className="ap-statLabel">Contributors</span>
                  <span className="ap-statVal">
                    {(selectedTeam && `${reviewRepoData.owner}/${reviewRepoData.repo}`.toLowerCase() === selectedTeam.repoFullName?.toLowerCase())
                      ? activeContributors
                      : "—"}
                  </span>
                </div>
                <div className="ap-auditStat">
                  <span className="ap-statLabel">Overdue Tasks</span>
                  <span className="ap-statVal">
                    {(selectedTeam && `${reviewRepoData.owner}/${reviewRepoData.repo}`.toLowerCase() === selectedTeam.repoFullName?.toLowerCase())
                      ? taskStats.overdue
                      : "—"}
                  </span>
                </div>
              </div>

              <div className="ap-auditSection">
                <h4>⚠️ Key Issues Identified</h4>
                <ul>
                  {reviewRepoData.inactiveHours > 24 && (
                    <li>
                      <strong>Repository Inactivity:</strong> Silent for {Math.round(reviewRepoData.inactiveHours / 24)} day(s) ({Math.round(reviewRepoData.inactiveHours)} hours).
                    </li>
                  )}
                  {(selectedTeam && `${reviewRepoData.owner}/${reviewRepoData.repo}`.toLowerCase() === selectedTeam.repoFullName?.toLowerCase()) && (
                    <>
                      {taskStats.overdue > 0 && (
                        <li>
                          <strong>Overdue Tasks:</strong> The team has {taskStats.overdue} overdue task(s) past their deadline.
                        </li>
                      )}
                      {activeContributors < members.length && (
                        <li>
                          <strong>Low Participation:</strong> Only {activeContributors} of {members.length} members are active.
                        </li>
                      )}
                      {totalCommits < members.length * 2 && (
                        <li>
                          <strong>Low Velocity:</strong> Only {totalCommits} total commits in the past 7 days.
                        </li>
                      )}
                    </>
                  )}
                  {reviewRepoData.inactiveHours <= 24 && (!selectedTeam || `${reviewRepoData.owner}/${reviewRepoData.repo}`.toLowerCase() !== selectedTeam.repoFullName?.toLowerCase() || (taskStats.overdue === 0 && activeContributors === members.length)) && (
                    <li className="ap-noIssues">No critical issues identified. The repository is active and healthy! ✅</li>
                  )}
                </ul>
              </div>

              <div className="ap-auditSection">
                <h4>💡 Actionable Recommendations</h4>
                <ul>
                  {reviewRepoData.inactiveHours > 24 && (
                    <li>Schedule a code push or review session to restart development activity.</li>
                  )}
                  {(selectedTeam && `${reviewRepoData.owner}/${reviewRepoData.repo}`.toLowerCase() === selectedTeam.repoFullName?.toLowerCase()) && (
                    <>
                      {taskStats.overdue > 0 && (
                        <li>Follow up with team members to update status or reschedule overdue tasks.</li>
                      )}
                      {activeContributors < members.length && (
                        <li>Assign smaller sprint tasks or hold a check-in with inactive contributors.</li>
                      )}
                      {totalCommits < members.length * 2 && (
                        <li>Set weekly commit milestones to improve overall velocity.</li>
                      )}
                    </>
                  )}
                  {(!selectedTeam || `${reviewRepoData.owner}/${reviewRepoData.repo}`.toLowerCase() !== selectedTeam.repoFullName?.toLowerCase()) && (
                    <li>Select this repository as the current target to view detailed team tasks and AI recommendations.</li>
                  )}
                </ul>
              </div>
            </div>

            <div className="ap-modalFooter">
              {selectedTeam && `${reviewRepoData.owner}/${reviewRepoData.repo}`.toLowerCase() === selectedTeam.repoFullName?.toLowerCase() && (
                <button
                  className="ap-btnPrimary"
                  onClick={() => {
                    refreshAnalytics();
                    closeReviewModal();
                  }}
                >
                  Sync & Refresh Repository
                </button>
              )}
              <button className="ap-btnSecondary" onClick={closeReviewModal}>Close Audit</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
