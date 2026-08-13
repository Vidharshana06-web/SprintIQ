import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import axios from "axios";
import {
  FaArrowLeft,
  FaBell,
  FaExclamationTriangle,
  FaInfoCircle,
  FaClock,
  FaTasks,
  FaShieldAlt,
  FaProjectDiagram,
  FaTimes,
} from "react-icons/fa";
import "./AlertsPage.css";

const API_BASE = import.meta.env.VITE_API_BASE;

// Helper: relative time ago
const formatTimeAgo = (date) => {
  if (!date) return "";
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


const TYPE_META = {
  ALL: { label: "All", icon: <FaBell /> },
  INACTIVITY: { label: "Inactivity", icon: <FaClock /> },
  DEADLINE: { label: "Deadlines", icon: <FaTasks /> },
  WORKLOAD: { label: "Workload", icon: <FaProjectDiagram /> },
  QUALITY: { label: "Quality", icon: <FaShieldAlt /> },
  DEPENDENCY: { label: "Dependency", icon: <FaInfoCircle /> },
};

// --- helpers: normalize backend variations ---
const normalizeUpper = (v) => String(v || "").trim().toUpperCase();

const normalizeType = (raw) => {
  const t = normalizeUpper(raw);
  if (t === "DEADLINES") return "DEADLINE";
  if (t === "DUE" || t === "DUE_DATE") return "DEADLINE";
  if (t === "INACTIVE") return "INACTIVITY";
  if (t === "WORK_LOAD" || t === "WORK LOAD") return "WORKLOAD";
  if (t === "DEPENDENCIES") return "DEPENDENCY";
  return t || "INFO";
};

const normalizeAlert = (a) => {
  const type = normalizeType(a?.type || a?.alertType || a?.category);
  return {
    ...a,
    _id: a?._id || a?.id || `${type}-${a?.createdAt || a?.time || Math.random()}`,
    type,
    title: a?.title || a?.heading || type,
    message: a?.message || a?.description || a?.reason || a?.summary || "",
    createdAt: (type === "INACTIVITY" && a?.lastCommitTime) ? a.lastCommitTime : (a?.createdAt || a?.time || a?.date || null),
    details: a?.details || a?.meta || a?.data || null,
    // keep notify fields if present
    notifiedCount: a?.notifiedCount ?? 0,
    lastNotifiedAt: a?.lastNotifiedAt ?? null,
  };
};

export default function AlertsPage() {
  const navigate = useNavigate();
  const token = useMemo(() => localStorage.getItem("token"), []);

  const [teams, setTeams] = useState([]);
  const [selectedTeamId, setSelectedTeamId] = useState("");
  const [selectedType, setSelectedType] = useState("ALL");

  const [loadingTeams, setLoadingTeams] = useState(true);
  const [loadingAlerts, setLoadingAlerts] = useState(false);
  const [err, setErr] = useState("");

  const [alerts, setAlerts] = useState([]);

  // dynamic tracking for client-side deadline alerts
  const [dynamicTracking, setDynamicTracking] = useState({});

  // modal
  const [selectedAlert, setSelectedAlert] = useState(null);

  // ✅ Take Action loading
  const [actionLoadingId, setActionLoadingId] = useState("");

  // load teams (with 30-second polling)
  useEffect(() => {
    const loadTeams = async (isBackground = false) => {
      try {
        if (!isBackground) {
          setLoadingTeams(true);
          setErr("");
        }

        const res = await axios.get(`${API_BASE}/api/teams`, {
          headers: { Authorization: `Bearer ${token}` },
        });

        if (res.data?.success) {
          const list = res.data.teams || [];
          setTeams(list);
          if (!selectedTeamId && list.length) setSelectedTeamId(list[0]._id);
        } else if (!isBackground) {
          setErr(res.data?.message || "Failed to load teams");
        }
      } catch (e) {
        if (!isBackground) setErr(e.response?.data?.message || "Failed to load teams");
      } finally {
        if (!isBackground) setLoadingTeams(false);
      }
    };

    loadTeams(false);
    const teamPoll = setInterval(() => loadTeams(true), 30000);
    return () => clearInterval(teamPoll);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);


  // load alerts (exposed as both manual + auto-called)
  const loadAlerts = async (isBackground = false) => {
    if (!selectedTeamId) return;

    try {
      setErr("");
      if (!isBackground) setLoadingAlerts(true);

      const res = await axios.get(`${API_BASE}/api/alerts`, {
        params: { teamId: selectedTeamId },
        headers: { Authorization: `Bearer ${token}` },
      });

      if (res.data?.success) {
        const raw = res.data.alerts || [];
        const normalized = Array.isArray(raw) ? raw.map(normalizeAlert) : [];
        setAlerts(normalized);
      } else {
        if (!isBackground) setErr(res.data?.message || "Failed to load alerts");
        if (!isBackground) setAlerts([]);
      }
    } catch (e) {
      if (!isBackground) setErr(e.response?.data?.message || "Failed to load alerts");
      if (!isBackground) setAlerts([]);
    } finally {
      if (!isBackground) setLoadingAlerts(false);
    }
  };

  useEffect(() => {
    loadAlerts(false);
    const alertPoll = setInterval(() => loadAlerts(true), 30000);
    return () => clearInterval(alertPoll);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTeamId]);

  const handleRefreshAlerts = async () => {
    if (!selectedTeamId) return;
    try {
      setErr("");
      setLoadingAlerts(true);
      const resRefresh = await axios.post(
        `${API_BASE}/api/teams/${selectedTeamId}/refresh-analytics`,
        {},
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (resRefresh.data?.success) {
        setTeams((prev) =>
          prev.map((t) =>
            t._id === selectedTeamId
              ? {
                  ...t,
                  analytics: resRefresh.data.analytics,
                  members: resRefresh.data.members,
                }
              : t
          )
        );
      }
      await loadAlerts(false);
    } catch (e) {
      setErr(e.response?.data?.message || "Failed to refresh alerts");
    } finally {
      setLoadingAlerts(false);
    }
  };


  // dynamically generate deadline alerts from selected team tasks and merge with backend alerts
  const combinedAlerts = useMemo(() => {
    const list = [...alerts];

    if (selectedTeamId && teams.length) {
      const selectedTeam = teams.find((t) => t._id === selectedTeamId);
      if (selectedTeam && selectedTeam.members) {
        const now = new Date();
        selectedTeam.members.forEach((m) => {
          const username = m.githubUsername || "";
          const email = m.email || "";
          
          // filter for tasks that are not done and have a due date in the past
          const overdueTasks = (m.tasks || []).filter(
            (t) =>
              (t.status || "").toUpperCase() !== "DONE" &&
              t.dueDate &&
              new Date(t.dueDate) < now
          );

          if (overdueTasks.length > 0) {
            const severity = overdueTasks.length > 1 ? "CRITICAL" : "WARNING";
            const title = overdueTasks.length > 1 ? "High Delivery Risk" : "Deadline Alert";
            const message = overdueTasks.length > 1
              ? `🔴 High Delivery Risk: ${username} has ${overdueTasks.length} overdue task(s) in this sprint.`
              : `⚠️ Deadline Alert: ${username} has 1 overdue task in this sprint.`;
            const recommendation = overdueTasks.length > 1
              ? `You have multiple overdue tasks in the current sprint. Please complete them immediately or request assistance.`
              : `You have an overdue task in this sprint. Please update the task status or adjust the due date.`;

            // avoid duplicates
            const exists = list.some(
              (a) =>
                a.type === "DEADLINE" &&
                String(a.githubUsername).toLowerCase() === username.toLowerCase()
            );

            if (!exists) {
              const tracking = dynamicTracking[username] || {};
              list.push({
                _id: `DEADLINE-${username}-${selectedTeamId}`,
                type: "DEADLINE",
                severity,
                title,
                message,
                recommendation,
                githubUsername: username,
                memberName: username,
                memberEmail: tracking.memberEmail || email,
                repoFullName: selectedTeam.repoFullName,
                createdAt: overdueTasks[0]?.dueDate || new Date().toISOString(),
                details: {
                  overdueTasksCount: overdueTasks.length,
                  overdueTasks: overdueTasks.map(t => ({
                    title: t.title,
                    dueDate: t.dueDate,
                    status: t.status
                  }))
                },
                notifiedCount: tracking.notifiedCount || 0,
                lastNotifiedAt: tracking.lastNotifiedAt || null,
                isDynamic: true
              });
            }
          }
        });
      }
    }
    return list;
  }, [alerts, selectedTeamId, teams, dynamicTracking]);

  // counts
  const counts = useMemo(() => {
    let critical = 0;
    let warning = 0;

    for (const a of combinedAlerts) {
      const s = normalizeUpper(a.severity);
      if (s === "CRITICAL") critical++;
      else if (s === "WARNING") warning++;
    }

    return { active: combinedAlerts.length, critical, warning };
  }, [combinedAlerts]);

  // filter list by tab
  const filteredAlerts = useMemo(() => {
    if (selectedType === "ALL") return combinedAlerts;
    return combinedAlerts.filter((a) => a.type === selectedType);
  }, [combinedAlerts, selectedType]);

  const severityPill = (sev = "") => {
    const s = normalizeUpper(sev);
    if (s === "CRITICAL") return "ap-sev ap-critical";
    if (s === "WARNING") return "ap-sev ap-warning";
    return "ap-sev ap-info";
  };

  const iconForSeverity = (sev = "") => {
    const s = normalizeUpper(sev);
    if (s === "CRITICAL") return <FaExclamationTriangle />;
    if (s === "WARNING") return <FaInfoCircle />;
    return <FaBell />;
  };

  const openDetails = (a) => setSelectedAlert(a);
  const closeDetails = () => setSelectedAlert(null);

  // ✅ Take Action: send email notification using client-side EmailJS (if configured), backend mailer, or fallback to client mailto
  const handleTakeAction = async (alertObj) => {
    if (!alertObj) return;

    // Fetch the email automatically from alertObj or the team members list
    const selectedTeam = teams.find((t) => t._id === selectedTeamId);
    const member = selectedTeam?.members?.find(
      (m) =>
        String(m.githubUsername || "").trim().toLowerCase() ===
        String(alertObj.githubUsername || "").trim().toLowerCase()
    );
    const emailRecipient = (alertObj.memberEmail || member?.email || "").trim();

    if (!emailRecipient) {
      alert("⚠️ No email address found for this team member in the database.");
      return;
    }

    const customMessage = alertObj.recommendation || alertObj.message || "Please complete your pending work as soon as possible.";

    const serviceId = import.meta.env.VITE_EMAILJS_SERVICE_ID;
    const templateId = import.meta.env.VITE_EMAILJS_TEMPLATE_ID;
    const publicKey = import.meta.env.VITE_EMAILJS_PUBLIC_KEY;
    const isClientEmailJSConfigured = !!(serviceId && templateId && publicKey);

    let sentSuccess = false;
    let methodUsed = "";

    console.log(`[Frontend] handleTakeAction initiated for alertId: ${alertObj._id}, recipient: ${emailRecipient}`);

    try {
      setActionLoadingId(alertObj._id);

      if (isClientEmailJSConfigured) {
        console.log(`[Frontend] Attempting EmailJS send to: ${emailRecipient}`);
        await axios.post("https://api.emailjs.com/api/v1.0/email/send", {
          service_id: serviceId,
          template_id: templateId,
          user_id: publicKey,
          template_params: {
            to_email: emailRecipient,
            email: emailRecipient,
            member_email: emailRecipient,
            to: emailRecipient,
            recipient: emailRecipient,
            subject: "SprintIQ – Action Required",
            message: customMessage,
            body: customMessage,
            repo_name: alertObj.repoFullName || "",
            repository: alertObj.repoFullName || "",
            username: alertObj.githubUsername || alertObj.memberName || "Team Member",
            member_name: alertObj.memberName || alertObj.githubUsername || "Team Member",
            inactive_hours: alertObj.inactiveHours || 0,
          },
        });
        methodUsed = "client-emailjs";
        console.log(`[Frontend] EmailJS send completed. Logging to backend...`);

        // Tell backend to log/record the action in DB
        try {
          await axios.post(
            `${API_BASE}/api/alerts/${alertObj._id}/notify`,
            {
              message: customMessage,
              email: emailRecipient,
              recordOnly: true,
            },
            { headers: { Authorization: `Bearer ${token}` } }
          );
          console.log(`[Frontend] Action successfully recorded in backend.`);
        } catch (e) {
          console.warn("[Frontend] Backend failed to log notification, but email was sent:", e.message);
        }
        sentSuccess = true;
      } else {
        console.log(`[Frontend] Attempting backend mail service send to: ${emailRecipient}`);
        const res = await axios.post(
          `${API_BASE}/api/alerts/${alertObj._id}/notify`,
          {
            message: customMessage,
            email: emailRecipient,
          },
          { headers: { Authorization: `Bearer ${token}` } }
        );
        console.log(`[Frontend] Backend mail service success. Response:`, res.data);
        methodUsed = "backend";
        sentSuccess = true;
      }
    } catch (err) {
      console.error("[Frontend] Notification dispatch failed:", err);
      const errMsg = err.response?.data?.message || err.response?.data?.error || err.message || "Failed to send notification email.";
      alert(`❌ Notification email failed to send: ${errMsg}`);
      sentSuccess = false;
    } finally {
      setActionLoadingId("");
    }

    if (sentSuccess) {
      if (alertObj.isDynamic) {
        setDynamicTracking((prev) => {
          const current = prev[alertObj.githubUsername] || { notifiedCount: 0 };
          return {
            ...prev,
            [alertObj.githubUsername]: {
              memberEmail: emailRecipient,
              notifiedCount: current.notifiedCount + 1,
              lastNotifiedAt: new Date().toISOString(),
            },
          };
        });
      } else {
        // Update UI immediately (notified count, time, and email)
        setAlerts((prev) =>
          prev.map((x) =>
            x._id === alertObj._id
              ? {
                  ...x,
                  memberEmail: emailRecipient,
                  notifiedCount: (x.notifiedCount || 0) + 1,
                  lastNotifiedAt: new Date().toISOString(),
                }
              : x
          )
        );
      }

      if (methodUsed === "client-emailjs") {
        alert(`📧 Notification email sent successfully directly via EmailJS to ${emailRecipient}! ✅`);
      } else if (methodUsed === "backend") {
        alert(`📧 Notification email sent successfully from backend to ${emailRecipient}! ✅`);
      } else {
        alert(`📧 Notification email sent successfully to ${emailRecipient}! ✅`);
      }
    }
  };

  return (
    <div className="al-root">
      {/* top */}
      <div className="al-top">
        <button className="al-back" onClick={() => navigate("/home")} type="button">
          <FaArrowLeft /> Back to Dashboard
        </button>

        <div className="al-title">
          <h1>Alert Monitoring</h1>
          <p>Detailed alerts by member, tasks, and activity signals</p>
        </div>

        <div className="al-controls">
          <select
            value={selectedTeamId}
            disabled={loadingTeams}
            onChange={(e) => {
              setSelectedTeamId(e.target.value);
              setSelectedType("ALL");
            }}
          >
            {teams.map((t) => (
              <option key={t._id} value={t._id}>
                {t.name} ({t.repoFullName})
              </option>
            ))}
            {!teams.length && <option>No teams</option>}
          </select>

          <button className="al-refresh" onClick={handleRefreshAlerts} disabled={loadingAlerts || !selectedTeamId}>
            {loadingAlerts ? "Refreshing..." : "Refresh"}
          </button>
        </div>
      </div>

      {err && <div className="al-error">{err}</div>}

      {/* KPI cards */}
      <div className="al-kpis">
        <div className="al-kpiCard">
          <div className="al-kpiRow">
            <span>Active Alerts</span>
            <FaBell />
          </div>
          <div className="al-kpiValue">{counts.active}</div>
        </div>

        <div className="al-kpiCard">
          <div className="al-kpiRow">
            <span>Critical</span>
            <FaExclamationTriangle />
          </div>
          <div className="al-kpiValue al-criticalText">{counts.critical}</div>
        </div>

        <div className="al-kpiCard">
          <div className="al-kpiRow">
            <span>Warnings</span>
            <FaInfoCircle />
          </div>
          <div className="al-kpiValue al-warningText">{counts.warning}</div>
        </div>
      </div>

      {/* Tabs (ALL and CATEGORIES) */}
      <div className="al-tabs">
        {Object.entries(TYPE_META).map(([typeKey, meta]) => {
          const count = typeKey === "ALL" 
            ? counts.active 
            : combinedAlerts.filter(a => a.type === typeKey).length;
            
          return (
            <button
              key={typeKey}
              className={selectedType === typeKey ? "active" : ""}
              type="button"
              onClick={() => setSelectedType(typeKey)}
            >
              <span className="al-tabIcon">{meta.icon}</span>
              <span>{meta.label}</span>
              <span className="al-tabCount">{count}</span>
            </button>
          );
        })}
      </div>

      {/* List */}
      <div className="al-list">
        {loadingAlerts && <div className="al-loading">Loading alerts...</div>}

        {!loadingAlerts && !filteredAlerts.length && <div className="al-empty">No alerts found ✅</div>}

        {filteredAlerts.map((a) => (
          <div
            key={a._id}
            className={`al-card sev-${normalizeUpper(a.severity)}${normalizeUpper(a.severity) === 'CRITICAL' ? ' isCritical' : ''}`}
          >
            <div className="al-cardHead">
              <div className="al-cardLeft">
                <div className="al-ic">{iconForSeverity(a.severity)}</div>
                <div>
                  <div className="al-cardTitle">{a.title || "Alert"}</div>
                  <div className="al-cardSub">
                    {a.memberName || a.githubUsername || a.memberEmail || "—"}
                    {a.repoFullName ? ` • ${a.repoFullName}` : ""}
                  </div>
                </div>
              </div>

              <div className={severityPill(a.severity)}>{normalizeUpper(a.severity || "INFO")}</div>
            </div>

            <div className="al-cardBody">
              <div className="al-msg">{a.message || "—"}</div>

              {a.recommendation && (
                <div className="al-actionBox">
                  <div className="al-actionTitle">Recommendation</div>
                  <div className="al-actionText">{a.recommendation}</div>
                </div>
              )}

              <div className="al-meta">
                <span>
                  Type: <b>{a.type || "—"}</b>
                </span>
                {a.createdAt && <span>• {formatTimeAgo(a.createdAt)}</span>}
              </div>
            </div>

            <div className="al-cardBtns">
              <button 
                className="al-btnGhost" 
                onClick={() => openDetails(a)} 
                type="button"
              >
                View Details
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* Details Modal */}
      {selectedAlert && (
        <div className="al-modalOverlay" onClick={closeDetails}>
          <div className="al-modal" onClick={(e) => e.stopPropagation()}>
            <div className="al-modalHead">
              <div>
                <div className="al-modalTitle">
                  {selectedAlert.title || selectedAlert.type || "Alert Details"}
                </div>
                <div className="al-modalSub">
                  {selectedAlert.memberName ||
                    selectedAlert.githubUsername ||
                    selectedAlert.memberEmail ||
                    "—"}
                  {selectedAlert.repoFullName ? ` • ${selectedAlert.repoFullName}` : ""}
                </div>
              </div>

              <button className="al-modalClose" onClick={closeDetails} type="button">
                <FaTimes />
              </button>
            </div>

            <div className="al-modalBody">
              <div className="al-modalRow">
                <span className={severityPill(selectedAlert.severity)}>
                  {normalizeUpper(selectedAlert.severity || "INFO")}
                </span>
                <span style={{ marginLeft: 10 }}>
                  Type: <b>{selectedAlert.type}</b>
                </span>
                {selectedAlert.createdAt && (
                  <span style={{ marginLeft: 10 }}>
                    • {formatTimeAgo(selectedAlert.createdAt)}
                  </span>
                )}
              </div>

              <div className="al-modalMsg">{selectedAlert.message || "No message provided."}</div>

              <div className="al-modalSection">
                <div className="al-modalSectionTitle">Details</div>
                <pre className="al-modalPre">
{selectedAlert.details
  ? JSON.stringify(selectedAlert.details, null, 2)
  : JSON.stringify(selectedAlert, null, 2)}
                </pre>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
