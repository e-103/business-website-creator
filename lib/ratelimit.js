// Fixed-window rate limiter stored in D1. Returns true if the request is allowed.
import { HttpError } from './http.js';

export async function hit(db, key, limit, windowMs, now = Date.now()) {
  const windowStart = now - windowMs;
  const row = await db.prepare(
    `INSERT INTO rate_limits (key, count, window_start) VALUES (?1, 1, ?2)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN window_start < ?3 THEN 1 ELSE count + 1 END,
       window_start = CASE WHEN window_start < ?3 THEN ?2 ELSE window_start END
     RETURNING count`,
  ).bind(key, now, windowStart).first();
  return (row ? row.count : 1) <= limit;
}

export async function enforce(db, key, limit, windowMs, message = 'Too many attempts. Please wait a few minutes and try again.') {
  if (!(await hit(db, key, limit, windowMs))) throw new HttpError(429, 'rate_limited', message);
}

/** Housekeeping: drop expired rows. Cheap; called occasionally. */
export async function cleanup(db, now = Date.now()) {
  await db.batch([
    db.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(now - 24 * 3600 * 1000),
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
  ]);
  // Keep 30 days of security events. Separate call so a missing table
  // (migration not applied yet) cannot break sign-in.
  try {
    await db.prepare('DELETE FROM security_events WHERE ts < ?').bind(now - 30 * 24 * 3600 * 1000).run();
  } catch { /* ignore */ }
}
