// Voting page: pick an election, cast one vote, then watch live results.
// Uses API_BASE from common.js.

const RESULTS_REFRESH_MS = 5000;

const token = sessionStorage.getItem("token");
const currentUser = sessionStorage.getItem("currentUser") || "";

const welcomeUser = document.getElementById("welcomeUser");
const logoutBtn = document.getElementById("logoutBtn");
const electionSelect = document.getElementById("electionSelect");
const electionTitle = document.getElementById("electionTitle");
const candidateList = document.getElementById("candidateList");
const voteMessage = document.getElementById("voteMessage");
const resultsSection = document.getElementById("resultsSection");
const resultsMeta = document.getElementById("resultsMeta");
const resultsList = document.getElementById("resultsList");

let currentElectionId = null;
let candidates = [];
let myCandidateId = null; // set once the user has voted in the current election
let pollTimer = null;

function goToLogin() {
  stopPolling();
  sessionStorage.clear();
  window.location.href = "login.html";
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

function imageUrl(file) {
  return `${API_BASE}/static/images/${encodeURIComponent(file)}`;
}

function setMessage(text, isError) {
  voteMessage.textContent = text || "";
  voteMessage.classList.toggle("is-error", Boolean(isError));
}

function init() {
  welcomeUser.textContent = `Logged in as: ${currentUser}`;
  logoutBtn.addEventListener("click", goToLogin);
  electionSelect.addEventListener("change", () => selectElection(electionSelect.value));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && myCandidateId !== null) loadResults();
  });
  loadElections();
}

// ----------------- Elections and candidates -----------------

async function loadElections() {
  try {
    const data = await api("/api/elections");
    if (!data.success) return setMessage("Failed to load elections.", true);

    electionSelect.replaceChildren();
    data.elections.forEach((e) => {
      const option = document.createElement("option");
      option.value = e.id;
      option.textContent = e.name;
      electionSelect.appendChild(option);
    });

    if (data.elections.length > 0) {
      selectElection(data.elections[0].id);
    } else {
      electionTitle.textContent = "No elections yet";
    }
  } catch (err) {
    console.error(err);
    setMessage("Error loading elections.", true);
  }
}

async function selectElection(electionId) {
  stopPolling();
  currentElectionId = electionId;
  electionSelect.value = electionId;
  myCandidateId = null;
  candidates = [];
  setMessage("");
  resultsSection.hidden = true;

  try {
    const [candidateData, status] = await Promise.all([
      api(`/api/candidates?electionId=${encodeURIComponent(electionId)}`),
      api(`/api/vote/status?electionId=${encodeURIComponent(electionId)}`)
    ]);
    if (electionId !== currentElectionId) return; // user switched election meanwhile

    if (!candidateData.success) return setMessage("Failed to load candidates.", true);

    electionTitle.textContent = `Candidates – ${candidateData.electionName}`;
    candidates = candidateData.candidates;
    myCandidateId = status.success && status.hasVoted ? String(status.candidateId) : null;

    renderCandidates();
    if (myCandidateId !== null) showLiveResults();
  } catch (err) {
    console.error(err);
    setMessage("Error loading candidates.", true);
  }
}

function renderCandidates() {
  candidateList.replaceChildren();
  const hasVoted = myCandidateId !== null;

  candidates.forEach((candidate) => {
    const isMine = hasVoted && String(candidate.id) === myCandidateId;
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

    const button = el("button", "btn-vote", isMine ? "Your vote" : "Vote");
    button.type = "button";
    button.disabled = hasVoted;
    if (!hasVoted) button.addEventListener("click", () => handleVote(candidate));
    card.appendChild(button);

    candidateList.appendChild(card);
  });
}

// ----------------- Voting -----------------

// Only one vote per election is allowed.
async function handleVote(candidate) {
  if (!currentElectionId || myCandidateId !== null) return;
  if (!confirm(`Vote for ${candidate.name} (${candidate.party})? You cannot change your vote.`)) return;

  const electionId = currentElectionId;
  try {
    const data = await api("/api/vote", {
      method: "POST",
      body: JSON.stringify({ electionId, candidateId: candidate.id })
    });

    if (!data.success) {
      setMessage(data.message, true);
      // already voted from another tab or device: show the voted state
      if (data.message && data.message.startsWith("You already voted")) selectElection(electionId);
      return;
    }
    if (electionId !== currentElectionId) return;

    myCandidateId = String(candidate.id);
    setMessage("Vote recorded. Live results are shown below.");
    renderCandidates();
    showLiveResults();
  } catch (err) {
    console.error(err);
    setMessage("Error submitting vote.", true);
  }
}

// ----------------- Live results -----------------

function showLiveResults() {
  resultsSection.hidden = false;
  loadResults();
  startPolling();
}

function startPolling() {
  stopPolling();
  pollTimer = setInterval(() => {
    if (document.visibilityState === "visible") loadResults();
  }, RESULTS_REFRESH_MS);
}

function stopPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
}

async function loadResults() {
  const electionId = currentElectionId;
  if (!electionId || myCandidateId === null) return;

  try {
    const data = await api(`/api/results/user?electionId=${encodeURIComponent(electionId)}`);
    if (electionId !== currentElectionId) return; // stale response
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

  const votes = (n) => `${n} vote${n === 1 ? "" : "s"}`;
  const time = new Date(data.updatedAt).toLocaleTimeString();
  resultsMeta.textContent = `${votes(total)} cast · updated ${time} · refreshes every ${RESULTS_REFRESH_MS / 1000} seconds`;

  resultsList.replaceChildren();
  [...data.candidates]
    .sort((a, b) => (counts[b.id] || 0) - (counts[a.id] || 0))
    .forEach((c) => {
      const count = counts[c.id] || 0;
      const percent = total > 0 ? Math.round((count / total) * 1000) / 10 : 0;
      const isLeader = leaders.includes(c.id);
      const isMine = String(c.id) === myCandidateId;

      const row = el("li", "result-row" + (isLeader ? " is-leader" : ""));

      const head = el("div", "result-head");
      const name = el("span", "result-name", c.name);
      if (c.party) name.appendChild(el("small", "", ` (${c.party})`));
      if (isLeader) name.appendChild(el("span", "result-tag", leaders.length > 1 ? "Tied lead" : "Leading"));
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
