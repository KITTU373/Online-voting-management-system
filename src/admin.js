// Admin panel. Uses API_BASE from common.js.
// Everything shown on the page is added as text, never as HTML, so names cannot inject code.

const $ = (id) => document.getElementById(id);
const statusLine = $("status");

let token = sessionStorage.getItem("adminToken");
let me = null; // { username, role }
let elections = [];
let lastCodes = []; // codes from the latest import, kept only in memory

// ----------------- Small helpers -----------------

// h("button", { class: "small", onclick: fn }, "Label") builds an element.
function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === false || value == null) continue;
    if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  children.flat().forEach((child) => child != null && node.append(child));
  return node;
}

function setStatus(message, isError) {
  statusLine.textContent = message || "";
  statusLine.classList.toggle("is-error", Boolean(isError));
}

const fmt = (iso) => new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

function toLocalInput(date) {
  const p = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}T${p(date.getHours())}:${p(date.getMinutes())}`;
}

// A date field in local time becomes an ISO string, or null when it is empty or not a date.
function inputToIso(value) {
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

function imageUrl(file) {
  if (file.startsWith("uploads/")) return `${API_BASE}/static/uploads/${encodeURIComponent(file.slice(8))}`;
  return `${API_BASE}/static/images/${encodeURIComponent(file)}`;
}

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  let data = {};
  try {
    data = await res.json();
  } catch {}
  if (res.status === 401 && token) {
    showLogin("Your session ended. Please log in again.");
    throw new Error("Session ended");
  }
  return data;
}

// Run an action, show its message, and keep the page alive if the server cannot be reached.
async function run(action) {
  try {
    return await action();
  } catch (err) {
    if (err.message !== "Session ended") {
      console.error(err);
      setStatus("Could not reach the server.", true);
    }
    return null;
  }
}

function statusChip(status) {
  return h("span", { class: `chip ${status}` }, status);
}

// ----------------- Login and tabs -----------------

function showLogin(message) {
  token = null;
  me = null;
  sessionStorage.removeItem("adminToken");
  $("loginBox").hidden = false;
  $("app").hidden = true;
  $("whoami").hidden = true;
  setStatus(message || "", Boolean(message));
}

async function showApp() {
  $("loginBox").hidden = true;
  $("app").hidden = false;
  $("whoami").hidden = false;
  $("whoText").textContent = `${me.username} (${me.role === "superadmin" ? "super admin" : "admin"})`;
  $("adminsTabBtn").hidden = me.role !== "superadmin";
  $("newAdminRole").closest("form").hidden = me.role !== "superadmin";
  await loadElections();
}

$("loginForm").addEventListener("submit", (e) => {
  e.preventDefault();
  run(async () => {
    const data = await api("/api/admin/login", {
      method: "POST",
      body: { username: $("adminUser").value.trim(), password: $("adminPass").value }
    });
    if (!data.success) return setStatus(data.message || "Login failed.", true);
    token = data.token;
    sessionStorage.setItem("adminToken", token);
    me = { username: data.username, role: data.role };
    $("loginForm").reset();
    setStatus("");
    await showApp();
  });
});

$("logoutBtn").addEventListener("click", async () => {
  await run(() => api("/api/admin/logout", { method: "POST", body: {} }));
  showLogin("Logged out.");
  setStatus("Logged out.");
});

function openTab(name) {
  document.querySelectorAll("[data-tab]").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  document.querySelectorAll("[data-panel]").forEach((p) => (p.hidden = p.dataset.panel !== name));
  setStatus("");
  if (name === "audit") loadAudit();
  if (name === "voters") loadVoters();
}
document.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => openTab(b.dataset.tab)));

function fillSelect(select, items, keep) {
  const previous = keep || select.value;
  select.replaceChildren(...items.map((e) => h("option", { value: e.id }, `${e.name} (${e.status})`)));
  if (items.some((e) => e.id === previous)) select.value = previous;
}

// ----------------- Elections -----------------

async function loadElections() {
  await run(async () => {
    const data = await api("/api/admin/elections");
    if (!data.success) return setStatus(data.message || "Could not load elections.", true);
    elections = data.elections;

    fillSelect($("candElection"), elections);
    fillSelect($("voterElection"), elections);
    fillSelect($("resultElection"), elections);
    renderElectionRows();
    loadCandidates();
  });
}

function renderElectionRows() {
  const rows = elections.map((e) => {
    const actions = [];
    if (e.status === "upcoming") {
      actions.push(h("button", { class: "small", onclick: () => electionAction("open-election", e, `Open "${e.name}" for voting now?`) }, "Open now"));
    }
    if (e.status === "open") {
      actions.push(h("button", { class: "small btn-ghost", onclick: () => electionAction("close-election", e, `Close "${e.name}" now? Voting ends immediately.`) }, "Close now"));
    }
    actions.push(h("button", { class: "small btn-ghost", onclick: () => jumpTo("voters", e.id) }, "Voters"));
    actions.push(h("button", { class: "small btn-ghost", onclick: () => jumpTo("results", e.id) }, "Results"));
    if (e.ballots === 0) {
      actions.push(h("button", { class: "small btn-danger", onclick: () => deleteElection(e) }, "Delete"));
    }

    return h(
      "tr",
      {},
      h("td", { class: "wrap" }, h("strong", {}, e.name), h("br"), h("span", { class: "hint" }, e.id)),
      h("td", {}, statusChip(e.status)),
      h("td", {}, fmt(e.opensAt)),
      h("td", {}, fmt(e.closesAt)),
      h("td", { class: "num" }, String(e.candidates)),
      h("td", { class: "num" }, e.access === "open" ? "Any account" : `${e.registered} of ${e.voters}`),
      h("td", { class: "num" }, String(e.ballots)),
      h("td", {}, actions)
    );
  });
  if (rows.length === 0) rows.push(h("tr", {}, h("td", { colspan: "8" }, "No elections yet. Create one below.")));
  $("electionRows").replaceChildren(...rows);
}

function jumpTo(tab, electionId) {
  const select = tab === "voters" ? $("voterElection") : $("resultElection");
  select.value = electionId;
  openTab(tab);
  if (tab === "results") loadResults();
}

async function electionAction(action, election, question) {
  if (!confirm(question)) return;
  await run(async () => {
    const data = await api(`/api/admin/${action}`, { method: "POST", body: { electionId: election.id } });
    setStatus(data.message, !data.success);
    if (data.success) loadElections();
  });
}

async function deleteElection(election) {
  if (!confirm(`Delete "${election.name}" with its candidates and voter list? This cannot be undone.`)) return;
  await run(async () => {
    const data = await api("/api/admin/delete-election", { method: "POST", body: { electionId: election.id } });
    setStatus(data.message, !data.success);
    if (data.success) loadElections();
  });
}

(function setDefaultTimes() {
  const opens = new Date(Date.now() + 60 * 60 * 1000);
  const closes = new Date(opens.getTime() + 24 * 60 * 60 * 1000);
  $("eOpens").value = toLocalInput(opens);
  $("eCloses").value = toLocalInput(closes);
})();

$("createElectionForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const opensAt = inputToIso($("eOpens").value);
  const closesAt = inputToIso($("eCloses").value);
  if (!opensAt || !closesAt) return setStatus("Choose an opening and a closing time.", true);

  run(async () => {
    const data = await api("/api/admin/create-election", {
      method: "POST",
      body: {
        id: $("eId").value.trim(),
        name: $("eName").value.trim(),
        description: $("eDesc").value.trim(),
        opensAt,
        closesAt,
        resultsVisibility: $("eVisibility").value,
        access: $("eAccess").value
      }
    });
    setStatus(data.message, !data.success);
    if (data.success) {
      $("eId").value = "";
      $("eName").value = "";
      $("eDesc").value = "";
      loadElections();
    }
  });
});

// ----------------- Candidates -----------------

async function loadCandidates() {
  const electionId = $("candElection").value;
  const list = $("candList");
  if (!electionId) return list.replaceChildren(h("li", {}, "Create an election first."));

  await run(async () => {
    const data = await (await fetch(`${API_BASE}/api/candidates?electionId=${encodeURIComponent(electionId)}`)).json();
    if (!data.success) return setStatus(data.message, true);
    const upcoming = data.election.status === "upcoming";

    const items = data.candidates.map((c) =>
      h(
        "li",
        {},
        h(
          "span",
          {},
          c.image ? h("img", { src: imageUrl(c.image), alt: "" }) : null,
          h("strong", {}, c.name || c.id),
          ` ${c.party || ""} `,
          h("span", { class: "hint" }, `id ${c.id}`)
        ),
        upcoming ? h("button", { class: "small btn-danger", onclick: () => deleteCandidate(electionId, c) }, "Remove") : null
      )
    );
    if (items.length === 0) items.push(h("li", {}, "No candidates yet."));
    if (!upcoming) items.push(h("li", { class: "hint" }, "Voting has opened, so candidates are locked."));
    list.replaceChildren(...items);
  });
}
$("candElection").addEventListener("change", loadCandidates);

async function deleteCandidate(electionId, candidate) {
  if (!confirm(`Remove ${candidate.name || candidate.id}?`)) return;
  await run(async () => {
    const data = await api("/api/admin/delete-candidate", { method: "POST", body: { electionId, candidateId: candidate.id } });
    setStatus(data.message, !data.success);
    if (data.success) {
      loadCandidates();
      loadElections();
    }
  });
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

// Upload the chosen file, if there is one. Returns the stored file name, "" for none, or null on error.
async function uploadIfChosen(input) {
  const file = input.files && input.files[0];
  if (!file) return "";
  if (file.size > 2 * 1024 * 1024) {
    setStatus(`${file.name} is larger than 2 MB.`, true);
    return null;
  }
  const data = await api("/api/admin/upload-image", { method: "POST", body: { data: await readFileAsBase64(file) } });
  if (!data.success) {
    setStatus(data.message, true);
    return null;
  }
  return data.file;
}

$("addCandidateForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const electionId = $("candElection").value;
  if (!electionId) return setStatus("Create an election first.", true);

  run(async () => {
    const image = await uploadIfChosen($("candImageFile"));
    if (image === null) return;
    const logo = await uploadIfChosen($("candLogoFile"));
    if (logo === null) return;

    const data = await api("/api/admin/add-candidate", {
      method: "POST",
      body: {
        electionId,
        candidate: {
          id: $("candId").value.trim(),
          name: $("candName").value.trim(),
          party: $("candParty").value.trim(),
          description: $("candDesc").value.trim(),
          image,
          logo
        }
      }
    });
    setStatus(data.message, !data.success);
    if (data.success) {
      $("addCandidateForm").reset();
      loadCandidates();
      loadElections();
    }
  });
});

// ----------------- Voters -----------------

async function loadVoters() {
  const electionId = $("voterElection").value;
  const body = $("voterRows");
  if (!electionId) return body.replaceChildren(h("tr", {}, h("td", { colspan: "5" }, "Create an election first.")));
  $("codesBox").hidden = true;
  lastCodes = [];

  await run(async () => {
    const data = await api(`/api/admin/voters?electionId=${encodeURIComponent(electionId)}`);
    if (!data.success) return setStatus(data.message, true);

    const rows = data.voters.map((v) =>
      h(
        "tr",
        {},
        h("td", { class: "wrap" }, v.voterId),
        h("td", { class: "wrap" }, v.name),
        h("td", {}, v.registered ? h("span", { class: "chip yes" }, "yes") : "no"),
        h("td", {}, v.voted ? h("span", { class: "chip yes" }, "yes") : "no"),
        h(
          "td",
          {},
          v.registered
            ? ""
            : [
                h("button", { class: "small btn-ghost", onclick: () => reissueCode(electionId, v.voterId) }, "New code"),
                h("button", { class: "small btn-danger", onclick: () => removeVoter(electionId, v.voterId) }, "Remove")
              ]
        )
      )
    );
    if (rows.length === 0) rows.push(h("tr", {}, h("td", { colspan: "5" }, "No voters yet. Add some above.")));
    body.replaceChildren(...rows);
  });
}
$("voterElection").addEventListener("change", loadVoters);

function showCodes(codes) {
  lastCodes = codes;
  $("codeRows").replaceChildren(
    ...codes.map((c) => h("tr", {}, h("td", { class: "wrap" }, c.voterId), h("td", { class: "wrap" }, c.name || ""), h("td", {}, h("code", {}, c.code))))
  );
  $("codesBox").hidden = codes.length === 0;
}

$("importBtn").addEventListener("click", () => {
  const electionId = $("voterElection").value;
  if (!electionId) return setStatus("Create an election first.", true);

  // "voter ID, name" per line
  const voters = $("voterPaste")
    .value.split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const comma = line.indexOf(",");
      return comma === -1 ? { voterId: line } : { voterId: line.slice(0, comma).trim(), name: line.slice(comma + 1).trim() };
    });
  if (voters.length === 0) return setStatus("Type or paste at least one voter.", true);

  run(async () => {
    const data = await api("/api/admin/voters/import", { method: "POST", body: { electionId, voters } });
    if (!data.success) return setStatus(data.message, true);

    const notes = [`Added ${data.created.length} voter${data.created.length === 1 ? "" : "s"}.`];
    if (data.alreadyListed) notes.push(`${data.alreadyListed} already on the list.`);
    if (data.invalid.length) notes.push(`Skipped invalid IDs: ${data.invalid.join(", ")}.`);
    setStatus(notes.join(" "));

    $("voterPaste").value = "";
    await loadVoters();
    showCodes(data.created); // after loadVoters, which hides the box
    loadElections();
  });
});

$("copyCodes").addEventListener("click", async () => {
  const textBlock = lastCodes.map((c) => `${c.voterId}\t${c.name || ""}\t${c.code}`).join("\n");
  try {
    await navigator.clipboard.writeText(textBlock);
    setStatus("Codes copied.");
  } catch {
    setStatus("Could not copy. Use Download CSV instead.", true);
  }
});

$("downloadCodes").addEventListener("click", () => {
  const quote = (v) => `"${String(v).replace(/"/g, '""')}"`;
  const csv = ["voter_id,name,code", ...lastCodes.map((c) => [c.voterId, c.name || "", c.code].map(quote).join(","))].join("\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  const link = h("a", { href: url, download: `registration-codes-${$("voterElection").value}.csv` });
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
});

async function reissueCode(electionId, voterId) {
  await run(async () => {
    const data = await api("/api/admin/voters/reissue-code", { method: "POST", body: { electionId, voterId } });
    if (!data.success) return setStatus(data.message, true);
    setStatus("New code made. The old code no longer works.");
    showCodes([{ voterId, name: "", code: data.code }]);
  });
}

async function removeVoter(electionId, voterId) {
  if (!confirm(`Remove ${voterId} from the voter list?`)) return;
  await run(async () => {
    const data = await api("/api/admin/voters/remove", { method: "POST", body: { electionId, voterId } });
    setStatus(data.message, !data.success);
    if (data.success) {
      loadVoters();
      loadElections();
    }
  });
}

$("resetForm").addEventListener("submit", (e) => {
  e.preventDefault();
  run(async () => {
    const data = await api("/api/admin/reset-code", { method: "POST", body: { username: $("resetUser").value.trim() } });
    const out = $("resetResult");
    out.hidden = false;
    out.textContent = data.success ? `Reset code: ${data.code} (valid for one hour)` : data.message;
    if (data.success) $("resetUser").value = "";
  });
});

// ----------------- Results -----------------

const COLORS = ["#ff7b00", "#4fc0d2", "#9b8cff", "#7bd88f", "#ff6b8b", "#f2c94c", "#56a0ff", "#c58af9", "#8fd3c1", "#e0a370"];

function drawPie(canvas, slices) {
  const ctx = canvas.getContext("2d");
  const size = canvas.width;
  const center = size / 2;
  const radius = size / 2 - 8;
  ctx.clearRect(0, 0, size, size);

  const total = slices.reduce((sum, s) => sum + s.value, 0);
  if (total === 0) {
    ctx.beginPath();
    ctx.arc(center, center, radius, 0, Math.PI * 2);
    ctx.fillStyle = "#2a2a2a";
    ctx.fill();
    ctx.fillStyle = "#a9a9a9";
    ctx.font = "18px Arial";
    ctx.textAlign = "center";
    ctx.fillText("No votes yet", center, center + 6);
    return;
  }

  let start = -Math.PI / 2;
  slices.forEach((s) => {
    if (s.value === 0) return;
    const end = start + (s.value / total) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(center, center);
    ctx.arc(center, center, radius, start, end);
    ctx.closePath();
    ctx.fillStyle = s.color;
    ctx.fill();
    ctx.strokeStyle = "#1c1c1c";
    ctx.lineWidth = 2;
    ctx.stroke();
    start = end;
  });
}

async function loadResults() {
  const electionId = $("resultElection").value;
  if (!electionId) return setStatus("Create an election first.", true);

  await run(async () => {
    const data = await api(`/api/admin/results?electionId=${encodeURIComponent(electionId)}`);
    if (!data.success) return setStatus(data.message, true);
    setStatus("");

    const { candidates, counts, total, leaders } = data;
    let summary;
    if (total === 0) summary = "No votes yet.";
    else if (leaders.length > 1) summary = `Tie between ${candidates.filter((c) => leaders.includes(c.id)).map((c) => c.name).join(" and ")} with ${counts[leaders[0]]} votes each.`;
    else summary = `${data.status === "closed" ? "Winner" : "Leading"}: ${candidates.find((c) => c.id === leaders[0]).name} with ${counts[leaders[0]]} votes.`;
    summary += ` Turnout: ${data.turnout}${data.voters ? ` of ${data.voters} listed voters` : ""}.`;
    if (data.invalid) summary += ` Warning: ${data.invalid} ballot${data.invalid === 1 ? "" : "s"} could not be read and ${data.invalid === 1 ? "was" : "were"} not counted.`;
    $("resultSummary").textContent = summary;

    const slices = candidates.map((c, i) => ({ label: c.name, value: counts[c.id] || 0, color: COLORS[i % COLORS.length] }));
    drawPie($("pie"), slices);
    $("resultList").replaceChildren(
      ...slices.map((s) => {
        const percent = total > 0 ? Math.round((s.value / total) * 1000) / 10 : 0;
        const swatch = h("span", { class: "swatch" });
        swatch.style.background = s.color;
        return h("li", {}, swatch, h("span", {}, `${s.label}: ${s.value} vote${s.value === 1 ? "" : "s"} (${percent}%)`));
      })
    );
  });
}
$("loadResultsBtn").addEventListener("click", loadResults);

// ----------------- Admin accounts -----------------

$("adminForm").addEventListener("submit", (e) => {
  e.preventDefault();
  run(async () => {
    const data = await api("/api/admin/admins", {
      method: "POST",
      body: { username: $("newAdminUser").value.trim(), password: $("newAdminPass").value, role: $("newAdminRole").value }
    });
    setStatus(data.message, !data.success);
    if (data.success) $("adminForm").reset();
  });
});

$("passwordForm").addEventListener("submit", (e) => {
  e.preventDefault();
  run(async () => {
    const data = await api("/api/admin/change-password", {
      method: "POST",
      body: { currentPassword: $("curPass").value, newPassword: $("newPass").value }
    });
    if (!data.success) return setStatus(data.message, true);
    token = data.token; // the old token was cancelled
    sessionStorage.setItem("adminToken", token);
    $("passwordForm").reset();
    setStatus("Password changed.");
  });
});

// ----------------- Audit log -----------------

async function loadAudit() {
  await run(async () => {
    const data = await api("/api/admin/audit");
    if (!data.success) return setStatus(data.message, true);

    const rows = data.entries.map((entry) => {
      let details = entry.details;
      try {
        const parsed = JSON.parse(entry.details);
        details = Object.keys(parsed).length ? Object.entries(parsed).map(([k, v]) => `${k}: ${v}`).join(", ") : "";
      } catch {}
      return h(
        "tr",
        {},
        h("td", { class: "num" }, String(entry.seq)),
        h("td", {}, fmt(entry.at)),
        h("td", { class: "wrap" }, entry.actor),
        h("td", { class: "wrap" }, entry.action),
        h("td", { class: "wrap" }, entry.target),
        h("td", { class: "wrap" }, details)
      );
    });
    if (rows.length === 0) rows.push(h("tr", {}, h("td", { colspan: "6" }, "Nothing logged yet.")));
    $("auditRows").replaceChildren(...rows);
  });
}
$("refreshAuditBtn").addEventListener("click", loadAudit);

$("verifyAuditBtn").addEventListener("click", () => {
  run(async () => {
    const data = await api("/api/admin/audit/verify");
    const out = $("auditResult");
    out.hidden = false;
    if (!data.success) out.textContent = data.message;
    else if (data.ok) out.textContent = `The log is intact. ${data.checked} entries checked.`;
    else out.textContent = `The log has been changed. The first bad entry is number ${data.brokenAt}.`;
  });
});

// ----------------- Start -----------------

(async function start() {
  if (!token) return showLogin();
  await run(async () => {
    const data = await api("/api/admin/me");
    if (!data.success) return showLogin();
    me = { username: data.username, role: data.role };
    await showApp();
  });
})();
