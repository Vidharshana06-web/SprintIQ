import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import axios from "axios";
import { FaArrowLeft } from "react-icons/fa";
import "./RepoDetails.css";

const API_BASE = import.meta.env.VITE_API_BASE;

// Helper: relative time ago
const formatTimeAgo = (date) => {
  if (!date) return "N/A";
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


export default function RepoDetails() {
  const { id } = useParams();
  const navigate = useNavigate();

  const token = useMemo(() => localStorage.getItem("token"), []);
  const [repo, setRepo] = useState(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    if (!token) navigate("/login");
  }, [token, navigate]);

  useEffect(() => {
    const loadRepo = async (isBackground = false) => {
      try {
        if (!isBackground) {
          setLoading(true);
          setErr("");
        }

        const res = await axios.get(`${API_BASE}/api/repos/${id}`, {
          headers: { Authorization: `Bearer ${token}` },
        });

        if (res.data.success) setRepo(res.data.repo);
        else if (!isBackground) setErr(res.data.message || "Failed to load repository");
      } catch (e) {
        if (!isBackground) setErr(e.response?.data?.message || "Network error");
      } finally {
        if (!isBackground) setLoading(false);
      }
    };

    loadRepo(false);
    const pollInterval = setInterval(() => loadRepo(true), 30000);
    return () => clearInterval(pollInterval);
  }, [id, token]);


  const refreshNow = async () => {
  try {
    setRefreshing(true);
    setErr("");

    const res = await axios.put(
      `${API_BASE}/api/repos/${id}/refresh`,
      {},
      { headers: { Authorization: `Bearer ${token}` } }
    );

    if (res.data.success) setRepo(res.data.repo);
    else setErr(res.data.message || "Refresh failed");
  } catch (e) {
    setErr(e.response?.data?.message || "Network error");
  } finally {
    setRefreshing(false);
  }
};

  return (
    <div className="rd-wrap">
      <div className="rd-top">
        <button className="rd-back" onClick={() => navigate("/home")}>
          <FaArrowLeft /> Back
        </button>
        <h2 className="rd-title">Repository Details</h2>

       <button
  className={`rd-refresh ${refreshing ? "loading" : ""}`}
  onClick={refreshNow}
  disabled={refreshing}
>
  {refreshing ? "Refreshing..." : "↻ Refresh Status"}
</button>


      </div>

      {loading && <div className="rd-card">Loading...</div>}
      {err && <div className="rd-card rd-err">{err}</div>}

      {repo && (
        <div className="rd-card">
          <h3 className="rd-name">
            {repo.owner}/{repo.repo}
          </h3>

          <div className="rd-grid">
            <div className="rd-item">
              <span>Status</span>
              <b className={`rd-pill ${repo.status}`}>{repo.status}</b>
            </div>

            <div className="rd-item">
              <span>Inactive Hours</span>
              <b>{repo.inactiveHours == null ? "No commits" : repo.inactiveHours}</b>
            </div>

            <div className="rd-item">
              <span>Last Commit Time</span>
              <b>{formatTimeAgo(repo.lastCommitTime)}</b>
            </div>

            <div className="rd-item">
              <span>Last Checked</span>
              <b>{formatTimeAgo(repo.lastChecked)}</b>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}