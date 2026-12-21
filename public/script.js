// Voting page: pick an election, cast one vote, keep a receipt and see results when they are allowed.
// Uses API_BASE from common.js.

const RESULTS_REFRESH_MS = 5000;

const token = sessionStorage.getItem("token");
const currentUser = sessionStorage.getItem("currentUser") || "";

const $ = (id) => document.getElementById(id);
const welcomeUser = $("welcomeUser");
const logoutBtn = $("logoutBtn");
const electionSelect = $("electionSelect");
const electionDescription = $("electionDescription");
const statusBanner = $("statusBanner");
const claimBox = $("claimBox");
const claimMessage = $("claimMessage");
const electionTitle = $("electionTitle");
const candidateList = $("candidateList");
const voteMessage = $("voteMessage");
const receiptBox = $("receiptBox");
const receiptCode = $("receiptCode");
const receiptMessage = $("receiptMessage");
const resultsSection = $("resultsSection");
const resultsMeta = $("resultsMeta");
const resultsList = $("resultsList");

let elections = [];
let election = null; // the selected election, as sent by the server
let candidates = [];
let voteState = { hasVoted: false, eligible: false };
let pollTimer = null;
let tickTimer = null;
let boundaryTimer = null;

// Small helpers for things kept only in this browser (choice and receipt).
// The server does not know what you chose, so this is the only place it is remembered.
function remember(key, value) {
  try {
    localStorage.setItem(`voting|${currentUser}|${key}`, value);
  } catch {}
}
function recall(key) {
  try {
    return localStorage.getItem(`voting|${currentUser}|${key}`);
  } catch {
    return null;
  }
}

function goToLogin() {
  stopTimers();
  sessionStorage.clear();
  window.location.href = "login.html";
}

async function logout() {
  try {
    await api("/api/auth/logout", { method: "POST", body: "{}" });
  } catch {}
  goToLogin();
}

if (sessionStorage.getItem("isLoggedIn") !== "true" || !token) {
  goToLogin();
} else {
  document.addEventListener("DOMContentLoaded", init);
}

// fetch wrapper: sends the login token and returns to the login page when it is no longer valid
async function api(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      Authorization: `Bearer ${token}`
    }
  });
  if (res.status === 401) {
    goToLogin();
    throw new Error("Not logged in");
  }
  return res.json();
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Images are a file name in public/images, or "uploads/<name>" for a file an admin uploaded.
function imageUrl(file) {
  if (file.startsWith("uploads/")) return `${API_BASE}/static/uploads/${encodeURIComponent(file.slice(8))}`;
  return `${API_BASE}/static/images/${encodeURIComponent(file)}`;
}

function setMessage(node, message, isError) {
  node.textContent = message || "";
  node.classList.toggle("is-error", Boolean(isError));
}

const fmt = (iso) => new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

function duration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m ${sec}s`;
  return `${m}m ${sec}s`;
}

function stopTimers() {
  [pollTimer, tickTimer, boundaryTimer].forEach((t) => t && clearInterval(t) && clearTimeout(t));
  pollTimer = tickTimer = boundaryTimer = null;
}

function init() {
  welcomeUser.textContent = `Logged in as: ${currentUser}`;
  logoutBtn.addEventListener("click", logout);
  electionSelect.addEventListener("change", () => selectElection(electionSelect.value));
  $("claimForm").addEventListener("submit", handleClaim);
  $("copyReceipt").addEventListener("click", copyReceipt);
  $("checkReceipt").addEventListener("click", checkReceipt);
  loadElections();
}

// ----------------- Elections -----------------

async function loadElections(selectId) {
  try {
    const data = await api("/api/elections");
    if (!data.success) return setMessage(voteMessage, "Failed to load elections.", true);

    elections = data.elections;
    electionSelect.replaceChildren();
    elections.forEach((e) => {
      const option = document.createElement("option");
      option.value = e.id;
      option.textContent = `${e.name} (${e.status})`;
      electionSelect.appendChild(option);
    });

    if (elections.length === 0) {
      electionTitle.textContent = "No elections yet";
      return;
    }
    const first = elections.find((e) => e.status === "open") || elections[0];
    selectElection(selectId || first.id);
  } catch (err) {
    console.error(err);
    setMessage(voteMessage, "Error loading elections.", true);
  }
}

async function selectElection(electionId) {
  stopTimers();
  electionSelect.value = electionId;
  setMessage(voteMessage, "");
  setMessage(claimMessage, "");
  setMessage(receiptMessage, "");

  try {
    const [candidateData, status] = await Promise.all([
      api(`/api/candidates?electionId=${encodeURIComponent(electionId)}`),
      api(`/api/vote/status?electionId=${encodeURIComponent(electionId)}`)
    ]);
    if (electionSelect.value !== electionId) return; // user switched election meanwhile
    if (!candidateData.success || !status.success) return setMessage(voteMessage, "Failed to load this election.", true);

    election = candidateData.election;
    candidates = candidateData.candidates;
    voteState = { hasVoted: status.hasVoted, eligible: status.eligible };

    electionTitle.textContent = `Candidates – ${election.name}`;
    electionDescription.textContent = election.description || "";
    renderAll();
    scheduleStatusChange();
  } catch (err) {
    console.error(err);
    setMessage(voteMessage, "Error loading this election.", true);
  }
}

// When voting is about to open or close, ask the server again so the page follows the real status.
function scheduleStatusChange() {
  const now = Date.now();
  const target = election.status === "upcoming" ? Date.parse(election.opensAt) : election.status === "open" ? Date.parse(election.closesAt) : null;
  if (target) {
    const wait = Math.min(target - now + 1500, 2 ** 31 - 1);
    boundaryTimer = setTimeout(() => loadElections(election.id), Math.max(wait, 1500));
  }
}

function renderAll() {
  renderBanner();
  renderClaimBox();
  renderCandidates();
  renderReceipt();
  renderResultsArea();
}

// ----------------- Status banner and countdown -----------------

function renderBanner() {
  statusBanner.className = `status-banner is-${election.status}`;
  clearInterval(tickTimer);

  const update = () => {
    const opens = Date.parse(election.opensAt);
    const closes = Date.parse(election.closesAt);
    if (election.status === "upcoming") {
      statusBanner.textContent = `Voting opens ${fmt(election.opensAt)} (in ${duration(opens - Date.now())})`;
    } else if (election.status === "open") {
      statusBanner.textContent = `Voting is open until ${fmt(election.closesAt)} (${duration(closes - Date.now())} left)`;
    } else {
      statusBanner.textContent = `Voting closed ${fmt(election.closesAt)}`;
    }
  };
  update();
  if (election.status !== "closed") tickTimer = setInterval(update, 1000);
}

// ----------------- Joining an election -----------------

function renderClaimBox() {
  claimBox.hidden = voteState.eligible || election.status === "closed";
}

async function handleClaim(e) {
  e.preventDefault();
  setMessage(claimMessage, "");
  try {
    const data = await api("/api/auth/claim", {
      method: "POST",
      body: JSON.stringify({ voterId: $("claimVoterId").value.trim(), code: $("claimCode").value.trim() })
    });
    if (!data.success) return setMessage(claimMessage, data.message, true);
    $("claimForm").reset();
    selectElection(election.id);
  } catch (err) {
    console.error(err);
    setMessage(claimMessage, "Error connecting to server.", true);
  }
}

// ----------------- Candidates and voting -----------------

function renderCandidates() {
  candidateList.replaceChildren();
  const myChoice = recall(`choice|${election.id}`);
  const canVote = election.status === "open" && voteState.eligible && !voteState.hasVoted;

  if (candidates.length === 0) candidateList.appendChild(el("p", "", "No candidates have been added yet."));

  candidates.forEach((candidate) => {
    const isMine = voteState.hasVoted && myChoice === String(candidate.id);
    const card = el("div", "candidate-card" + (isMine ? " is-choice" : ""));

    const top = el("div", "candidate-top");
    if (candidate.image) {
      const img = el("img", "candidate-img");
      img.src = imageUrl(candidate.image);
      img.alt = candidate.name || "Candidate";
      top.appendChild(img);
    }

    const info = el("div", "candidate-info");
    info.appendChild(el("h3", "", candidate.name));
    const partyRow = el("div", "candidate-party-row");
    if (candidate.logo) {
      const logo = el("img", "party-logo");
      logo.src = imageUrl(candidate.logo);
      logo.alt = candidate.party || "Party";
      partyRow.appendChild(logo);
    }
    partyRow.appendChild(el("span", "candidate-party", candidate.party));
    info.appendChild(partyRow);
    top.appendChild(info);
    card.appendChild(top);

    card.appendChild(el("p", "candidate-desc", candidate.description));

    let label = "Vote";
    if (isMine) label = "Your vote";
    else if (voteState.hasVoted) label = "Vote cast";
    else if (election.status === "upcoming") label = "Not open yet";
    else if (election.status === "closed") label = "Voting closed";
    else if (!voteState.eligible) label = "Not on voter list";

    const button = el("button", "btn-vote", label);
    button.type = "button";
    button.disabled = !canVote;
    if (canVote) button.addEventListener("click", () => handleVote(candidate));
    card.appendChild(button);

    candidateList.appendChild(card);
  });
}

// Only one vote per election is allowed.
async function handleVote(candidate) {
  if (!election || election.status !== "open" || voteState.hasVoted) return;
  if (!confirm(`Vote for ${candidate.name} (${candidate.party})? You cannot change your vote.`)) return;

  const electionId = election.id;
  try {
    const data = await api("/api/vote", {
      method: "POST",
      body: JSON.stringify({ electionId, candidateId: String(candidate.id) })
    });

    if (!data.success) {
      setMessage(voteMessage, data.message, true);
      selectElection(electionId); // the status may have changed (already voted, closed)
      return;
    }
    if (!election || election.id !== electionId) return;

    remember(`choice|${electionId}`, String(candidate.id));
    remember(`receipt|${electionId}`, data.receipt);
    voteState.hasVoted = true;
    setMessage(voteMessage, "Vote recorded. Keep your receipt below.");
    renderAll();
  } catch (err) {
    console.error(err);
    setMessage(voteMessage, "Error submitting vote.", true);
  }
}

// ----------------- Receipt -----------------

function renderReceipt() {
  const receipt = recall(`receipt|${election.id}`);
  receiptBox.hidden = !(voteState.hasVoted && receipt);
  receiptCode.textContent = receipt || "";
}

async function copyReceipt() {
  try {
    await navigator.clipboard.writeText(receiptCode.textContent);
    setMessage(receiptMessage, "Copied.");
  } catch {
    setMessage(receiptMessage, "Select the code and copy it by hand.", true);
  }
}

async function checkReceipt() {
  try {
    const res = await fetch(`${API_BASE}/api/receipt/${encodeURIComponent(receiptCode.textContent)}`);
    const data = await res.json();
    setMessage(
      receiptMessage,
      data.success ? `Your ballot is stored and will be counted (${data.electionName}).` : data.message,
      !data.success
    );
  } catch (err) {
    console.error(err);
    setMessage(receiptMessage, "Error connecting to server.", true);
  }
}

// ----------------- Results -----------------

function renderResultsArea() {
  resultsList.replaceChildren();
  if (election.resultsVisible) {
    resultsSection.hidden = false;
    resultsMeta.textContent = "Loading results...";
    loadResults();
    // Results keep changing only while voting is open.
    if (election.status === "open") pollTimer = setInterval(() => document.visibilityState === "visible" && loadResults(), RESULTS_REFRESH_MS);
  } else if (election.status === "upcoming") {
    resultsSection.hidden = true;
  } else {
    resultsSection.hidden = false;
    resultsMeta.textContent = "Results are hidden until voting closes, so early results cannot sway other voters.";
  }
}

async function loadResults() {
  const electionId = election && election.id;
  if (!electionId) return;
  try {
    const data = await api(`/api/results?electionId=${encodeURIComponent(electionId)}`);
    if (!election || election.id !== electionId) return; // stale answer
    if (!data.success) {
      resultsMeta.textContent = data.message || "Could not load results.";
      return;
    }
    renderResults(data);
  } catch (err) {
    console.error(err);
    resultsMeta.textContent = "Could not refresh results. Trying again shortly.";
  }
}

function renderResults(data) {
  const { total, counts, leaders } = data;
  const myChoice = voteState.hasVoted ? recall(`choice|${election.id}`) : null;

  const votes = (n) => `${n} vote${n === 1 ? "" : "s"}`;
  const state = data.status === "closed" ? "Final results" : `Live results, refreshing every ${RESULTS_REFRESH_MS / 1000} seconds`;
  resultsMeta.textContent = `${state} · ${votes(total)} counted · updated ${new Date(data.updatedAt).toLocaleTimeString()}`;

  resultsList.replaceChildren();
  [...data.candidates]
    .sort((a, b) => (counts[b.id] || 0) - (counts[a.id] || 0))
    .forEach((c) => {
      const count = counts[c.id] || 0;
      const percent = total > 0 ? Math.round((count / total) * 1000) / 10 : 0;
      const isLeader = leaders.includes(c.id);
      const isMine = myChoice === String(c.id);

      const row = el("li", "result-row" + (isLeader ? " is-leader" : ""));
      const head = el("div", "result-head");
      const name = el("span", "result-name", c.name);
      if (c.party) name.appendChild(el("small", "", ` (${c.party})`));
      if (isLeader) {
        const word = data.status === "closed" ? (leaders.length > 1 ? "Tied" : "Winner") : leaders.length > 1 ? "Tied lead" : "Leading";
        name.appendChild(el("span", "result-tag", word));
      }
      if (isMine) name.appendChild(el("span", "result-tag is-mine", "Your vote"));
      head.appendChild(name);
      head.appendChild(el("span", "result-votes", `${votes(count)} · ${percent}%`));
      row.appendChild(head);

      const bar = el("div", "result-bar");
      bar.setAttribute("role", "img");
      bar.setAttribute("aria-label", `${c.name}: ${percent} percent`);
      const fill = el("span");
      fill.style.width = `${percent}%`;
      bar.appendChild(fill);
      row.appendChild(bar);

      resultsList.appendChild(row);
    });
}
