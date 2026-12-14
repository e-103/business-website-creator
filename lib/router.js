// Every API endpoint is listed here. To add one: write a handler in lib/routes/
// and add a line to ROUTES.
import { HttpError, errorResponse } from './http.js';
import * as pub from './routes/public.js';
import * as admin from './routes/admin.js';
import * as hooks from './routes/webhooks.js';
import { buildEvent, recordEvent } from './securitylog.js';

const ROUTES = [
  ['GET', '/api/menu', pub.getMenuRoute],
  ['GET', '/api/pickup', pub.getPickupRoute],
  ['POST', '/api/orders', pub.createOrderRoute],
  ['GET', '/api/orders/:token', pub.getOrderRoute],

  ['POST', '/api/webhooks/stripe', hooks.stripeWebhookRoute],
  ['POST', '/api/webhooks/square', hooks.squareWebhookRoute],

  ['GET', '/api/admin/session', admin.sessionRoute],
  ['POST', '/api/admin/login', admin.loginRoute],
  ['POST', '/api/admin/logout', admin.logoutRoute],
  ['POST', '/api/admin/password', admin.passwordRoute],
  ['GET', '/api/admin/orders', admin.listOrdersRoute],
  ['POST', '/api/admin/orders/:num/status', admin.orderStatusRoute],
  ['POST', '/api/admin/orders/:num/paid', admin.orderPaidRoute],
  ['GET', '/api/admin/menu', admin.adminMenuRoute],
  ['PUT', '/api/admin/items/:id', admin.upsertItemRoute],
  ['DELETE', '/api/admin/items/:id', admin.deleteItemRoute],
  ['POST', '/api/admin/items/:id/sold-out', admin.soldOutRoute],
  ['PUT', '/api/admin/categories/:id', admin.upsertCategoryRoute],
  ['DELETE', '/api/admin/categories/:id', admin.deleteCategoryRoute],
  ['PUT', '/api/admin/modifier-groups/:id', admin.upsertGroupRoute],
  ['DELETE', '/api/admin/modifier-groups/:id', admin.deleteGroupRoute],
  ['GET', '/api/admin/settings', admin.getSettingsRoute],
  ['PUT', '/api/admin/settings', admin.putSettingsRoute],
  ['GET', '/api/admin/locations', admin.listLocationsRoute],
  ['PUT', '/api/admin/locations/:id', admin.putLocationRoute],
  ['POST', '/api/admin/locations/:id/pause', admin.pauseLocationRoute],
  ['GET', '/api/admin/security-events', admin.securityEventsRoute],
];

const compiled = ROUTES.map(([method, path, handler]) => {
  const keys = [];
  const pattern = path.replace(/:([a-z]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; });
  return { method, regex: new RegExp(`^${pattern}/?$`), keys, handler };
});

export function match(method, pathname) {
  let pathMatched = false;
  for (const r of compiled) {
    const m = r.regex.exec(pathname);
    if (!m) continue;
    pathMatched = true;
    if (r.method !== method) continue;
    const params = {};
    r.keys.forEach((k, i) => {
      try { params[k] = decodeURIComponent(m[i + 1]); } catch { params[k] = ''; }
    });
    return { handler: r.handler, params };
  }
  return { handler: null, pathMatched };
}

export async function handle(context) {
  const { request, env } = context;
  // Handlers can add context for the security log (e.g. which role signed in).
  const audit = { role: '', detail: '' };
  let response;
  try {
    if (!env.DB) throw new Error('D1 binding "DB" is missing — check wrangler.toml');
    const url = new URL(request.url);
    const { handler, params, pathMatched } = match(request.method, url.pathname);
    if (!handler) {
      throw pathMatched ? new HttpError(405, 'method_not_allowed', 'Method not allowed') : new HttpError(404, 'not_found', 'Not found');
    }
    response = await handler({ request, env, url, params, audit, waitUntil: (p) => context.waitUntil(p) });
  } catch (err) {
    if (!(err instanceof HttpError)) audit.detail = (err && err.message) || 'unhandled error';
    else if (!audit.detail) audit.detail = err.code;
    response = errorResponse(err);
  }
  // Record security-relevant outcomes after responding (does not slow the request).
  try {
    const event = buildEvent(request, response.status, audit);
    if (event) {
      const p = recordEvent(env.DB, event);
      if (context.waitUntil) context.waitUntil(p); else await p;
    }
  } catch { /* logging must never break the site */ }
  return response;
}
