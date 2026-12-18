// Shared by every page.
// When the page is served by the Node server, use the same address.
// When it is opened with Live Server (port 5500) or from a file, talk to the server on port 3000.
const API_BASE =
  (location.protocol === "http:" || location.protocol === "https:") && location.port !== "5500"
    ? ""
    : "http://localhost:3000";
