// lib/election.js
// Election timing and results rules. Pure functions, so they are easy to test.

const VISIBILITY = ["after_close", "live"];
const ACCESS = ["roll", "open"];
const MAX_DURATION_MS = 366 * 24 * 60 * 60 * 1000;

// upcoming: before opensAt. open: voting allowed. closed: at or after closesAt.
function electionStatus(election, now = new Date()) {
  if (now < new Date(election.opensAt)) return "upcoming";
  if (now >= new Date(election.closesAt)) return "closed";
  return "open";
}

// "after_close" keeps results hidden until voting ends, so early results cannot sway later
// voters. "live" shows them as soon as voting starts.
function resultsVisible(election, now = new Date()) {
  const status = electionStatus(election, now);
  if (status === "upcoming") return false;
  if (election.resultsVisibility === "live") return true;
  return status === "closed";
}

function parseDate(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time);
}

// Checks the opening and closing time. A new election must close in the future.
function parseWindow(opensAt, closesAt, now = new Date()) {
  const opens = parseDate(opensAt);
  const closes = parseDate(closesAt);
  if (!opens) return { ok: false, message: "Opening time is missing or not a valid date" };
  if (!closes) return { ok: false, message: "Closing time is missing or not a valid date" };
  if (closes <= opens) return { ok: false, message: "Closing time must be after the opening time" };
  if (closes <= now) return { ok: false, message: "Closing time must be in the future" };
  if (closes - opens > MAX_DURATION_MS) return { ok: false, message: "An election can stay open for at most 366 days" };
  return { ok: true, opensAt: opens, closesAt: closes };
}

module.exports = { VISIBILITY, ACCESS, electionStatus, resultsVisible, parseWindow };
