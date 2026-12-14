// Security event logging.
// Every security-relevant request outcome is:
//   1. printed as one JSON line (visible live in `wrangler pages deployment tail`)
//   2. saved to the security_events table (Pages does not keep logs, so we do)
// Logging must never break the site: every failure here is swallowed.
//
// Privacy rules: never log passwords, tokens, cookies, request bodies,
// or customer details (names, phones, emails). Paths are logged WITHOUT
// query strings because customer order links carry a token there.

const MAX = { path: 200, ua: 200, detail: 300 };

/** Decide whether a finished API request is worth recording, and how. */
export function classify({ method, path, status }) {
  if (path === '/api/admin/login' && method === 'POST') {
    if (status === 200) return { type: 'login_success', severity: 'info' };
    if (status === 401) return { type: 'login_failed', severity: 'medium' };
  }
  if (path === '/api/admin/password' && method === 'POST' && status === 200) {
    return { type: 'password_changed', severity: 'high' };
  }
  if (status === 429) return { type: 'rate_limited', severity: 'high' };
  if (status === 401) return { type: 'auth_denied', severity: 'low' };
  if (status === 403) return { type: 'forbidden', severity: 'medium' };
  if (status === 400 && path.startsWith('/api/webhooks/')) {
    return { type: 'bad_webhook_signature', severity: 'high' };
  }
  if (status >= 500) return { type: 'server_error', severity: 'high' };
  if (status === 404) return { type: 'not_found', severity: 'info' }; // scanners probing for files
  return null;
}

function clip(value, n) {
  return String(value || '').replace(/[\r\n\t]+/g, ' ').slice(0, n);
}

/** Build the event record from a request + response (no I/O, easy to test). */
export function buildEvent(request, status, { role = '', detail = '' } = {}, now = Date.now()) {
  const url = new URL(request.url);
  const kind = classify({ method: request.method, path: url.pathname, status });
  if (!kind) return null;
  return {
    ts: now,
    type: kind.type,
    severity: kind.severity,
    ip: clip(request.headers.get('CF-Connecting-IP') || 'local', 64),
    method: clip(request.method, 10),
    path: clip(url.pathname, MAX.path), // no query string on purpose
    status,
    role: clip(role, 10),
    user_agent: clip(request.headers.get('User-Agent'), MAX.ua),
    detail: clip(detail, MAX.detail),
  };
}

/** Print + store. Safe to call from waitUntil(); never throws. */
export async function recordEvent(db, event) {
  if (!event) return;
  try {
    console.log(JSON.stringify({ security_event: event }));
  } catch { /* ignore */ }
  if (!db) return;
  try {
    await db.prepare(
      `INSERT INTO security_events (ts, type, severity, ip, method, path, status, role, user_agent, detail)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(event.ts, event.type, event.severity, event.ip, event.method, event.path,
      event.status, event.role, event.user_agent, event.detail).run();
  } catch (err) {
    // Table missing (migration not applied yet) or D1 hiccup: keep serving the site.
    console.error('security log write failed:', err && err.message);
  }
}

/** Summary + recent events for the owner's Security tab. */
export async function securityOverview(db, { hours = 24, limit = 200 } = {}) {
  const since = Date.now() - hours * 3600 * 1000;
  const counts = await db.prepare(
    'SELECT type, severity, COUNT(*) AS n FROM security_events WHERE ts > ? GROUP BY type, severity ORDER BY n DESC',
  ).bind(since).all();
  const topIps = await db.prepare(
    `SELECT ip, COUNT(*) AS n FROM security_events
     WHERE ts > ? AND type IN ('login_failed','auth_denied','forbidden','rate_limited','bad_webhook_signature')
     GROUP BY ip ORDER BY n DESC LIMIT 10`,
  ).bind(since).all();
  const recent = await db.prepare(
    'SELECT * FROM security_events ORDER BY ts DESC LIMIT ?',
  ).bind(limit).all();
  return { hours, counts: counts.results, top_ips: topIps.results, recent: recent.results };
}
