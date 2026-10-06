// Input validation helpers. Every value from a browser goes through these
// before it touches the database.
import { HttpError } from './http.js';

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁦-⁩]/g;

export function bad(field, message) {
  return new HttpError(400, 'invalid', message, { field });
}

/** Trim, strip control characters, enforce max length. Returns '' for null/undefined. */
export function cleanText(value, max, { field = 'text', multiline = false, required = false } = {}) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') throw bad(field, `${field} must be text`);
  let s = value.replace(CONTROL_CHARS, '');
  s = multiline ? s.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n') : s.replace(/\s+/g, ' ');
  s = s.trim();
  if (required && !s) throw bad(field, `${field} is required`);
  if (s.length > max) throw bad(field, `${field} is too long (max ${max})`);
  return s;
}

/** US phone numbers → "(956) 555-1234". */
export function normalizePhone(value, field = 'phone') {
  if (typeof value !== 'string') throw bad(field, 'Phone number is required');
  let digits = value.replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) digits = digits.slice(1);
  if (digits.length !== 10 || /^[01]/.test(digits)) throw bad(field, 'Enter a 10-digit phone number');
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
}

export function cleanEmail(value, { field = 'email', required = false } = {}) {
  const s = cleanText(value, 254, { field });
  if (!s) {
    if (required) throw bad(field, 'Email is required');
    return '';
  }
  if (!/^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-zA-Z]{2,}$/.test(s)) throw bad(field, 'Enter a valid email');
  return s.toLowerCase();
}

export const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function cleanId(value, field = 'id') {
  if (typeof value !== 'string' || !ID_RE.test(value)) {
    throw bad(field, `${field} must use lowercase letters, numbers, - or _`);
  }
  return value;
}

export function cleanInt(value, min, max, field = 'number') {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (!Number.isInteger(n) || n < min || n > max) throw bad(field, `${field} must be a whole number from ${min} to ${max}`);
  return n;
}

export function cleanBool(value, field = 'flag') {
  if (typeof value !== 'boolean') throw bad(field, `${field} must be true or false`);
  return value;
}

export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$|^24:00$/;
export const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export function cleanTime(value, field = 'time') {
  if (typeof value !== 'string' || !TIME_RE.test(value)) throw bad(field, `${field} must look like 14:30`);
  return value;
}

/** Only same-site paths or https URLs are allowed for images (blocks javascript: etc). */
export function cleanImageUrl(value, field = 'image') {
  const s = cleanText(value, 500, { field });
  if (!s) return '';
  if (/^\/[A-Za-z0-9_.\-][A-Za-z0-9/_.\-]*$/.test(s) && !s.includes('..') && !s.includes('//')) return s;
  try {
    const u = new URL(s);
    if (u.protocol === 'https:') return u.toString();
  } catch { /* fall through */ }
  throw bad(field, 'Image must be a /images/... path or an https:// link');
}

export function cleanHttpsUrl(value, field = 'url') {
  const s = cleanText(value, 1000, { field });
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol === 'https:') return u.toString();
  } catch { /* fall through */ }
  throw bad(field, `${field} must be an https:// link`);
}
