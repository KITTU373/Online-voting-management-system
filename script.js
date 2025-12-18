const API_BASE = "http://localhost:3000";

// protect page
if (sessionStorage.getItem("isLoggedIn") !== "true") {
  window.location.href = "login.html";
}

const currentUser = sessionStorage.getItem("currentUser") || "Guest";

const welcomeUser = document.getElementById("welcomeUser");
const logoutBtn = document.getElementById("logoutBtn");
const electionSelect = document.getElementById("electionSelect");
const electionTitle = document.getElementById("electionTitle");
const candidateList = document.getElementById("candidateList");
const resultsList = document.getElementById("resultsList");

let elections = [];
let currentElectionId = null;

document.addEventListener("DOMContentLoaded", () => {
  if (welcomeUser) {
    welcomeUser.textContent = `Logged in as: ${currentUser}`;
  }
  loadElections();
});

// load list of elections (Andhra, Telangana)
async function loadElections() {
  try {
    const res = await fetch(`${API_BASE}/api/elections`);
    const data = await res.json();

    if (!data.success) {
      alert("Failed to load elections.");
      return;
    }

    elections = data.elections;
    electionSelect.innerHTML = "";

    elections.forEach((e) => {
      const option = document.createElement("option");
      option.value = e.id;
      option.textContent = e.name;
      electionSelect.appendChild(option);
    });

    if (elections.length > 0) {
      currentElectionId = elections[0].id;
      electionSelect.value = currentElectionId;
      loadCandidates();
   
    }

    electionSelect.addEventListener("change", () => {
      currentElectionId = electionSelect.value;
      loadCandidates();
   
    });
  } catch (err) {
    console.error(err);
    alert("Error loading elections.");
  }
}

// load candidates for selected election
async function loadCandidates() {
  if (!currentElectionId) return;

  try {
    const res = await fetch(
      `${API_BASE}/api/candidates?electionId=${currentElectionId}`
    );
    const data = await res.json();

    if (!data.success) {
      alert("Failed to load candidates.");
      return;
    }

    electionTitle.textContent = `Candidates – ${data.electionName}`;
    renderCandidates(data.candidates);
  } catch (err) {
    console.error(err);
    alert("Error loading candidates.");
  }
}

function renderCandidates(candidates) {
  if (!candidateList) return;
  candidateList.innerHTML = "";

  candidates.forEach(candidate => {
    const card = document.createElement("div");
    card.className = "candidate-card";

    const imgHtml = candidate.image
      ? `<img src="http://localhost:3000/static/images/${candidate.image}" alt="${candidate.name}" class="candidate-img">`
      : "";
    const logoHtml = candidate.logo
      ? `<img src="http://localhost:3000/static/images/${candidate.logo}" alt="${candidate.party}" class="party-logo">`
      : "";

    card.innerHTML = `
      <div style="display:flex;gap:12px;align-items:center;">
        ${imgHtml}
        <div style="flex:1">
          <h3 style="margin:0 0 6px 0;">${candidate.name}</h3>
          <div style="display:flex;align-items:center;gap:8px;">
            ${logoHtml}
            <span class="candidate-party">${candidate.party}</span>
          </div>
        </div>
      </div>

      <p class="candidate-desc">${candidate.description}</p>
      <button class="btn-vote" data-id="${candidate.id}">Vote</button>
    `;

    card.querySelector("button").addEventListener("click", () => handleVote(candidate.id));
    candidateList.appendChild(card);
  });
}



// vote function — only one vote per election allowed
async function handleVote(candidateId) {
  if (!currentElectionId) return;

  if (!confirm("Are you sure you want to vote in this election?")) return;

  try {
    const res = await fetch(`${API_BASE}/api/vote`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: currentUser,
        electionId: currentElectionId,
        candidateId,
      }),
    });

    const data = await res.json();
    if (!data.success) {
      alert(data.message);
      return;
    }

    alert("Vote recorded! You can now see results.");
  
  } catch (err) {
    console.error(err);
    alert("Error submitting vote.");
  }
}

logoutBtn.addEventListener("click", () => {
  sessionStorage.clear();
  window.location.href = "login.html";
});
