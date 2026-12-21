// lib/security.js
// Security headers for every response (the same job the helmet package does).

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join("; ");

function securityHeaders() {
  return function securityHeadersMiddleware(req, res, next) {
    res.setHeader("Content-Security-Policy", CSP);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    // same-site (not same-origin) so a page opened from Live Server on port 5500 can still load images.
    res.setHeader("Cross-Origin-Resource-Policy", "same-site");
    // Only tell browsers to insist on HTTPS when this request came in over HTTPS.
    if (req.secure) res.setHeader("Strict-Transport-Security", "max-age=15552000; includeSubDomains");
    // API answers contain personal or live data and must not be cached.
    if (req.path.startsWith("/api/")) res.setHeader("Cache-Control", "no-store");
    next();
  };
}

module.exports = { securityHeaders, CSP };
