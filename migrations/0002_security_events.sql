-- Security monitoring: an append-only record of security-relevant events
-- (sign-ins, denied requests, rate limits, bad webhook signatures, server errors).
-- Cloudflare Pages only streams logs live and does not keep them, so we store
-- them here. Rows older than 30 days are removed by cleanup() in lib/ratelimit.js.
-- No app route updates or deletes individual rows (append-only by design).

CREATE TABLE IF NOT EXISTS security_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  ts         INTEGER NOT NULL,              -- unix ms
  type       TEXT NOT NULL,                 -- login_success|login_failed|auth_denied|forbidden|rate_limited|bad_webhook_signature|password_changed|server_error|not_found
  severity   TEXT NOT NULL CHECK (severity IN ('info','low','medium','high')),
  ip         TEXT NOT NULL DEFAULT '',
  method     TEXT NOT NULL DEFAULT '',
  path       TEXT NOT NULL DEFAULT '',
  status     INTEGER NOT NULL DEFAULT 0,
  role       TEXT NOT NULL DEFAULT '',      -- owner|staff when known
  user_agent TEXT NOT NULL DEFAULT '',
  detail     TEXT NOT NULL DEFAULT ''       -- short message, never secrets or customer data
);
CREATE INDEX IF NOT EXISTS security_events_ts ON security_events(ts);
CREATE INDEX IF NOT EXISTS security_events_type_ts ON security_events(type, ts);
CREATE INDEX IF NOT EXISTS security_events_ip_ts ON security_events(ip, ts);
