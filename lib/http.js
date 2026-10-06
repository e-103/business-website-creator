// Shared HTTP helpers for all API routes.

export class HttpError extends Error {
  constructor(status, code, message = code, extra = undefined) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

// Applied to every Function response. Static files get the same via public/_headers.
export const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

export function withSecurityHeaders(response) {
  const res = new Response(response.body, response);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    if (!res.headers.has(k)) res.headers.set(k, v);
  }
  return res;
}

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...SECURITY_HEADERS,
      ...headers,
    },
  });
}

export function errorResponse(err) {
  if (err instanceof HttpError) {
    return json({ error: err.code, message: err.message, ...(err.extra || {}) }, err.status);
  }
  console.error('Unhandled error:', err && err.stack ? err.stack : err);
  return json({ error: 'server_error', message: 'Something went wrong. Please try again.' }, 500);
}

const MAX_BODY_BYTES = 64 * 1024;

export async function readText(request, maxBytes = MAX_BODY_BYTES) {
  const declared = Number(request.headers.get('Content-Length') || 0);
  if (declared > maxBytes) throw new HttpError(413, 'too_large', 'Request too large');
  const text = await request.text();
  if (text.length > maxBytes) throw new HttpError(413, 'too_large', 'Request too large');
  return text;
}

export async function readJson(request, maxBytes = MAX_BODY_BYTES) {
  const type = request.headers.get('Content-Type') || '';
  if (!type.toLowerCase().startsWith('application/json')) {
    throw new HttpError(415, 'bad_content_type', 'Expected JSON');
  }
  const text = await readText(request, maxBytes);
  try {
    const data = JSON.parse(text);
    if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new Error('not an object');
    return data;
  } catch {
    throw new HttpError(400, 'bad_json', 'Invalid JSON');
  }
}

export function clientIp(request) {
  return request.headers.get('CF-Connecting-IP') || 'local';
}

// Rejects cross-site state-changing requests (CSRF defense in depth on top of
// SameSite=Strict cookies and the JSON content-type requirement).
export function assertSameOrigin(request) {
  const origin = request.headers.get('Origin');
  if (!origin) return; // non-browser clients (curl, server-to-server) send none
  const url = new URL(request.url);
  if (origin !== url.origin) throw new HttpError(403, 'bad_origin', 'Cross-origin request blocked');
}
