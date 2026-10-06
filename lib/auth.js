// Staff/owner login sessions.
// - Passwords are PBKDF2-hashed in the admin_users table (see scripts/set-password.mjs).
// - The browser gets a random token in an HttpOnly, SameSite=Strict cookie;
//   only its SHA-256 hash is stored, so a database leak can't be replayed.
import { HttpError } from './http.js';
import { randomToken, sha256Hex, verifyPassword } from './security.js';

const COOKIE = 'yy_session';
const TTL = { owner: 12 * 3600 * 1000, staff: 30 * 24 * 3600 * 1000 }; // staff tablet stays signed in

function readCookie(request, name) {
  const header = request.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > -1 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}

function cookieAttrs(request, maxAgeSec) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${secure}`;
}

/** Try the password against owner, then staff. Returns the role or null. */
export async function checkPassword(db, password) {
  const { results } = await db.prepare('SELECT role, password_hash FROM admin_users').all();
  // Check owner first so a shared password never downgrades the owner.
  results.sort((a, b) => (a.role === 'owner' ? -1 : 1) - (b.role === 'owner' ? -1 : 1));
  for (const row of results) {
    if (await verifyPassword(password, row.password_hash)) return row.role;
  }
  return null;
}

/** True if the password matches the stored password for this exact role. */
export async function matchesRole(db, role, password) {
  const row = await db.prepare('SELECT password_hash FROM admin_users WHERE role = ?').bind(role).first();
  return !!row && (await verifyPassword(password, row.password_hash));
}

export async function hasAnyAdmin(db) {
  const row = await db.prepare('SELECT COUNT(*) AS n FROM admin_users').first();
  return row && row.n > 0;
}

export async function createSession(db, request, role) {
  const token = randomToken(32);
  const ttl = TTL[role];
  await db.prepare('INSERT INTO sessions (token_hash, role, expires_at) VALUES (?, ?, ?)')
    .bind(await sha256Hex(token), role, Date.now() + ttl).run();
  return `${COOKIE}=${token}; ${cookieAttrs(request, Math.floor(ttl / 1000))}`;
}

export async function destroySession(db, request) {
  const token = readCookie(request, COOKIE);
  if (token) await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(token)).run();
  return `${COOKIE}=; ${cookieAttrs(request, 0)}`;
}

/** Returns { role } or null. */
export async function getSession(db, request) {
  const token = readCookie(request, COOKIE);
  if (!token || token.length > 100) return null;
  const row = await db.prepare('SELECT role, expires_at FROM sessions WHERE token_hash = ?')
    .bind(await sha256Hex(token)).first();
  if (!row || row.expires_at < Date.now()) return null;
  return { role: row.role };
}

export async function requireRole(db, request, roles) {
  const session = await getSession(db, request);
  if (!session) throw new HttpError(401, 'unauthorized', 'Please sign in');
  if (!roles.includes(session.role)) throw new HttpError(403, 'forbidden', 'Only the owner can do that');
  return session;
}

/** Log out every device for a role (used after a password change). */
export async function revokeRole(db, role) {
  await db.prepare('DELETE FROM sessions WHERE role = ?').bind(role).run();
}
