// Staff + owner API. Every handler checks the session role first.
//   staff: see/update orders, mark items sold out, pause a location
//   owner: everything (menu, prices, hours, settings, passwords)
import { HttpError, json, readJson, clientIp, assertSameOrigin } from '../http.js';
import {
  cleanText, cleanId, cleanInt, cleanBool, cleanImageUrl, cleanHttpsUrl, cleanTime, bad,
} from '../validate.js';
import { getSettings, saveSettings, getLocations, getLocation, getMenu, parseJson } from '../db.js';
import { cleanSettingsPatch } from '../settings.js';
import { DAYS } from '../hours.js';
import { enforce, cleanup } from '../ratelimit.js';
import { hashPassword } from '../security.js';
import { checkPassword, matchesRole, createSession, destroySession, getSession, requireRole, revokeRole, hasAnyAdmin } from '../auth.js';
import { rowToOrder, adminOrderView, KITCHEN_STATUSES } from '../orders.js';
import { providerStatus } from '../payments.js';
import { securityOverview } from '../securitylog.js';

const ANY = ['owner', 'staff'];
const OWNER = ['owner'];

async function guard(ctx, roles, { mutating = true } = {}) {
  if (mutating) assertSameOrigin(ctx.request);
  return requireRole(ctx.env.DB, ctx.request, roles);
}

// ---------- session ----------

export async function sessionRoute({ env, request }) {
  const session = await getSession(env.DB, request);
  return json({ role: session ? session.role : null, needs_setup: !(await hasAnyAdmin(env.DB)) });
}

export async function loginRoute({ env, request, audit: ctxAudit }) {
  assertSameOrigin(request);
  const db = env.DB;
  await enforce(db, `login:${clientIp(request)}`, 8, 15 * 60 * 1000, 'Too many sign-in attempts. Wait 15 minutes and try again.');
  const body = await readJson(request, 4096);
  const password = typeof body.password === 'string' ? body.password : '';
  if (!password || password.length > 200) throw new HttpError(401, 'bad_login', 'Wrong password');
  const role = await checkPassword(db, password);
  if (!role) throw new HttpError(401, 'bad_login', 'Wrong password');
  if (ctxAudit) ctxAudit.role = role;
  await cleanup(db);
  const cookie = await createSession(db, request, role);
  return json({ role }, 200, { 'Set-Cookie': cookie });
}

export async function logoutRoute({ env, request }) {
  assertSameOrigin(request);
  const cookie = await destroySession(env.DB, request);
  return json({ ok: true }, 200, { 'Set-Cookie': cookie });
}

export async function passwordRoute(ctx) {
  await guard(ctx, OWNER);
  const db = ctx.env.DB;
  await enforce(db, `pw:${clientIp(ctx.request)}`, 5, 15 * 60 * 1000);
  const body = await readJson(ctx.request, 4096);
  const role = body.role === 'staff' ? 'staff' : body.role === 'owner' ? 'owner' : null;
  if (!role) throw bad('role', 'Choose owner or staff');
  if ((await checkPassword(db, String(body.current_password || ''))) !== 'owner') {
    throw new HttpError(403, 'bad_login', 'Your current owner password is wrong');
  }
  const pw = typeof body.new_password === 'string' ? body.new_password : '';
  if (pw.length < 10 || pw.length > 200) throw bad('new_password', 'New password must be at least 10 characters');
  // If both roles shared a password, staff would sign in as owner.
  const other = role === 'owner' ? 'staff' : 'owner';
  if (await matchesRole(db, other, pw)) {
    throw bad('new_password', 'Owner and staff passwords must be different');
  }
  await db.prepare(
    'INSERT INTO admin_users (role, password_hash, updated_at) VALUES (?, ?, ?) ON CONFLICT(role) DO UPDATE SET password_hash = excluded.password_hash, updated_at = excluded.updated_at',
  ).bind(role, await hashPassword(pw), Date.now()).run();
  await revokeRole(db, role);
  if (ctx.audit) { ctx.audit.role = 'owner'; ctx.audit.detail = `changed ${role} password`; }
  const headers = {};
  if (role === 'owner') headers['Set-Cookie'] = await createSession(db, ctx.request, 'owner');
  return json({ ok: true }, 200, headers);
}

// ---------- orders ----------

export async function listOrdersRoute(ctx) {
  await guard(ctx, ANY, { mutating: false });
  const view = ctx.url.searchParams.get('view') || 'active';
  const db = ctx.env.DB;
  let stmt;
  if (view === 'active') {
    stmt = db.prepare(`SELECT * FROM orders WHERE status IN ('new','preparing','ready') ORDER BY created_at LIMIT 200`);
  } else if (view === 'recent') {
    stmt = db.prepare('SELECT * FROM orders WHERE created_at > ? ORDER BY created_at DESC LIMIT 300')
      .bind(Date.now() - 3 * 24 * 3600 * 1000);
  } else {
    throw bad('view', 'Unknown view');
  }
  const { results } = await stmt.all();
  return json({ orders: results.map((r) => adminOrderView(rowToOrder(r))), server_time: Date.now() });
}

async function loadOrderByNum(db, numStr) {
  const num = Number(numStr);
  if (!Number.isInteger(num) || num < 1) throw new HttpError(404, 'not_found', 'Order not found');
  const r = await db.prepare('SELECT * FROM orders WHERE num = ?').bind(num).first();
  if (!r) throw new HttpError(404, 'not_found', 'Order not found');
  return rowToOrder(r);
}

export async function orderStatusRoute(ctx) {
  await guard(ctx, ANY);
  const db = ctx.env.DB;
  const order = await loadOrderByNum(db, ctx.params.num);
  const body = await readJson(ctx.request, 1024);
  if (!KITCHEN_STATUSES.includes(body.status)) throw bad('status', 'Unknown status');
  if (order.status === 'awaiting_payment' && body.status !== 'cancelled') {
    throw new HttpError(409, 'unpaid', 'This online order has not been paid yet');
  }
  await db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE num = ?').bind(body.status, Date.now(), order.num).run();
  return json({ ok: true });
}

export async function orderPaidRoute(ctx) {
  await guard(ctx, ANY);
  const db = ctx.env.DB;
  const order = await loadOrderByNum(db, ctx.params.num);
  const body = await readJson(ctx.request, 1024);
  if (order.payment_method !== 'pickup') throw new HttpError(409, 'not_pickup', 'Card orders are marked paid automatically');
  const paid = cleanBool(body.paid, 'paid');
  await db.prepare('UPDATE orders SET payment_status = ?, updated_at = ? WHERE num = ?')
    .bind(paid ? 'paid' : 'unpaid', Date.now(), order.num).run();
  return json({ ok: true });
}

// ---------- menu ----------

export async function adminMenuRoute(ctx) {
  await guard(ctx, ANY, { mutating: false });
  const [menu, locations] = await Promise.all([getMenu(ctx.env.DB, { publicOnly: false }), getLocations(ctx.env.DB)]);
  return json({ ...menu, locations: locations.map(({ id, name }) => ({ id, name })) });
}

export async function soldOutRoute(ctx) {
  await guard(ctx, ANY);
  const db = ctx.env.DB;
  const id = cleanId(ctx.params.id);
  const body = await readJson(ctx.request, 1024);
  const location = await getLocation(db, typeof body.location_id === 'string' ? body.location_id : '');
  if (!location) throw bad('location_id', 'Unknown location');
  const soldOut = cleanBool(body.sold_out, 'sold_out');
  const row = await db.prepare('SELECT sold_out_at FROM items WHERE id = ?').bind(id).first();
  if (!row) throw new HttpError(404, 'not_found', 'Item not found');
  const set = new Set(parseJson(row.sold_out_at, []));
  if (soldOut) set.add(location.id); else set.delete(location.id);
  await db.prepare('UPDATE items SET sold_out_at = ? WHERE id = ?').bind(JSON.stringify([...set]), id).run();
  return json({ ok: true, sold_out_at: [...set] });
}

const cents = (v, field) => cleanInt(v, 0, 1000000, field);

export async function upsertItemRoute(ctx) {
  await guard(ctx, OWNER);
  const db = ctx.env.DB;
  const id = cleanId(ctx.params.id);
  const b = await readJson(ctx.request, 16 * 1024);
  const categoryId = cleanId(b.category_id, 'category_id');
  if (!(await db.prepare('SELECT 1 FROM categories WHERE id = ?').bind(categoryId).first())) {
    throw bad('category_id', 'Unknown category');
  }
  const groups = Array.isArray(b.modifier_groups) ? b.modifier_groups.map((g) => cleanId(g, 'modifier_groups')) : [];
  if (groups.length > 10) throw bad('modifier_groups', 'Too many option groups');
  for (const g of groups) {
    if (!(await db.prepare('SELECT 1 FROM modifier_groups WHERE id = ?').bind(g).first())) throw bad('modifier_groups', `Unknown option group: ${g}`);
  }
  const item = {
    category_id: categoryId,
    name_en: cleanText(b.name_en, 80, { field: 'name_en', required: true }),
    name_es: cleanText(b.name_es, 80, { field: 'name_es' }),
    desc_en: cleanText(b.desc_en, 300, { field: 'desc_en' }),
    desc_es: cleanText(b.desc_es, 300, { field: 'desc_es' }),
    price_cents: cents(b.price_cents, 'price_cents'),
    image: cleanImageUrl(b.image),
    modifier_groups: JSON.stringify([...new Set(groups)]),
    active: cleanBool(b.active, 'active') ? 1 : 0,
    featured: cleanBool(b.featured, 'featured') ? 1 : 0,
    placeholder: cleanBool(b.placeholder ?? false, 'placeholder') ? 1 : 0,
    sort: cleanInt(b.sort ?? 0, 0, 10000, 'sort'),
  };
  await db.prepare(
    `INSERT INTO items (id, category_id, name_en, name_es, desc_en, desc_es, price_cents, image, modifier_groups, active, featured, placeholder, sort)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
     ON CONFLICT(id) DO UPDATE SET category_id=?2, name_en=?3, name_es=?4, desc_en=?5, desc_es=?6, price_cents=?7,
       image=?8, modifier_groups=?9, active=?10, featured=?11, placeholder=?12, sort=?13`,
  ).bind(id, item.category_id, item.name_en, item.name_es, item.desc_en, item.desc_es, item.price_cents, item.image,
    item.modifier_groups, item.active, item.featured, item.placeholder, item.sort).run();
  return json({ ok: true });
}

export async function deleteItemRoute(ctx) {
  await guard(ctx, OWNER);
  // Past orders keep a snapshot of item names/prices, so deleting is safe.
  await ctx.env.DB.prepare('DELETE FROM items WHERE id = ?').bind(cleanId(ctx.params.id)).run();
  return json({ ok: true });
}

export async function upsertCategoryRoute(ctx) {
  await guard(ctx, OWNER);
  const id = cleanId(ctx.params.id);
  const b = await readJson(ctx.request, 4096);
  const c = [
    id,
    cleanText(b.name_en, 60, { field: 'name_en', required: true }),
    cleanText(b.name_es, 60, { field: 'name_es' }),
    cleanText(b.note_en, 120, { field: 'note_en' }),
    cleanText(b.note_es, 120, { field: 'note_es' }),
    cleanInt(b.sort ?? 0, 0, 10000, 'sort'),
    cleanBool(b.active, 'active') ? 1 : 0,
  ];
  await ctx.env.DB.prepare(
    `INSERT INTO categories (id, name_en, name_es, note_en, note_es, sort, active) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
     ON CONFLICT(id) DO UPDATE SET name_en=?2, name_es=?3, note_en=?4, note_es=?5, sort=?6, active=?7`,
  ).bind(...c).run();
  return json({ ok: true });
}

export async function deleteCategoryRoute(ctx) {
  await guard(ctx, OWNER);
  const db = ctx.env.DB;
  const id = cleanId(ctx.params.id);
  if (await db.prepare('SELECT 1 FROM items WHERE category_id = ? LIMIT 1').bind(id).first()) {
    throw new HttpError(409, 'not_empty', 'Move or delete the items in this category first');
  }
  await db.prepare('DELETE FROM categories WHERE id = ?').bind(id).run();
  return json({ ok: true });
}

export async function upsertGroupRoute(ctx) {
  await guard(ctx, OWNER);
  const id = cleanId(ctx.params.id);
  const b = await readJson(ctx.request, 16 * 1024);
  if (!Array.isArray(b.options) || b.options.length === 0 || b.options.length > 40) throw bad('options', 'Add 1–40 options');
  const seen = new Set();
  const options = b.options.map((o, i) => {
    if (!o || typeof o !== 'object') throw bad('options', 'Bad option');
    const oid = cleanId(o.id, `options[${i}].id`);
    if (seen.has(oid)) throw bad('options', `Duplicate option id: ${oid}`);
    seen.add(oid);
    return {
      id: oid,
      name_en: cleanText(o.name_en, 60, { field: 'option name', required: true }),
      name_es: cleanText(o.name_es, 60, { field: 'option name (es)' }),
      price_cents: cleanInt(o.price_cents, -100000, 100000, 'option price'),
    };
  });
  const type = b.type === 'single' ? 'single' : b.type === 'multi' ? 'multi' : null;
  if (!type) throw bad('type', 'Type must be single or multi');
  const row = [
    id,
    cleanText(b.name_en, 60, { field: 'name_en', required: true }),
    cleanText(b.name_es, 60, { field: 'name_es' }),
    type,
    cleanBool(b.required, 'required') ? 1 : 0,
    cleanInt(b.max_select ?? 0, 0, 40, 'max_select'),
    JSON.stringify(options),
    cleanBool(b.placeholder ?? false, 'placeholder') ? 1 : 0,
  ];
  await ctx.env.DB.prepare(
    `INSERT INTO modifier_groups (id, name_en, name_es, type, required, max_select, options, placeholder) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
     ON CONFLICT(id) DO UPDATE SET name_en=?2, name_es=?3, type=?4, required=?5, max_select=?6, options=?7, placeholder=?8`,
  ).bind(...row).run();
  return json({ ok: true });
}

export async function deleteGroupRoute(ctx) {
  await guard(ctx, OWNER);
  const db = ctx.env.DB;
  const id = cleanId(ctx.params.id);
  const { results } = await db.prepare('SELECT name_en, modifier_groups FROM items').all();
  const users = results.filter((r) => parseJson(r.modifier_groups, []).includes(id)).map((r) => r.name_en);
  if (users.length) throw new HttpError(409, 'in_use', `Remove this option group from these items first: ${users.slice(0, 5).join(', ')}${users.length > 5 ? '…' : ''}`);
  await db.prepare('DELETE FROM modifier_groups WHERE id = ?').bind(id).run();
  return json({ ok: true });
}

// ---------- settings & locations ----------

export async function getSettingsRoute(ctx) {
  await guard(ctx, OWNER, { mutating: false });
  const { settings, business } = await getSettings(ctx.env.DB);
  const locations = await getLocations(ctx.env.DB);
  return json({ settings, business, locations, providers: providerStatus(ctx.env), email_configured: !!ctx.env.RESEND_API_KEY });
}

export async function putSettingsRoute(ctx) {
  await guard(ctx, OWNER);
  const patch = cleanSettingsPatch(await readJson(ctx.request, 16 * 1024));
  await saveSettings(ctx.env.DB, patch);
  return json({ ok: true });
}

function cleanHours(hours) {
  if (!hours || typeof hours !== 'object' || Array.isArray(hours)) throw bad('hours', 'Bad hours');
  const out = {};
  for (const d of DAYS) {
    const list = hours[d] ?? [];
    if (!Array.isArray(list) || list.length > 3) throw bad('hours', `Bad hours for ${d}`);
    out[d] = list.map((pair) => {
      if (!Array.isArray(pair) || pair.length !== 2) throw bad('hours', `Bad hours for ${d}`);
      const [open, close] = [cleanTime(pair[0], 'open time'), cleanTime(pair[1], 'close time')];
      if (close <= open) throw bad('hours', `Closing time must be after opening time (${d})`);
      return [open, close];
    });
  }
  return out;
}

export async function putLocationRoute(ctx) {
  await guard(ctx, OWNER);
  const id = cleanId(ctx.params.id);
  const b = await readJson(ctx.request, 16 * 1024);
  const num = (v, field, min, max) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n < min || n > max) throw bad(field, `Bad ${field}`);
    return n;
  };
  const row = [
    id,
    cleanText(b.name, 60, { field: 'name', required: true }),
    cleanText(b.address, 120, { field: 'address' }),
    cleanText(b.city, 60, { field: 'city' }),
    cleanText(b.region, 30, { field: 'region' }),
    cleanText(b.postal_code, 15, { field: 'postal_code' }),
    cleanText(b.phone, 30, { field: 'phone' }),
    cleanHttpsUrl(b.maps_url, 'maps_url'),
    num(b.lat, 'lat', -90, 90),
    num(b.lng, 'lng', -180, 180),
    JSON.stringify(cleanHours(b.hours)),
    cleanBool(b.ordering_paused ?? false, 'ordering_paused') ? 1 : 0,
    cleanInt(b.sort ?? 0, 0, 1000, 'sort'),
  ];
  await ctx.env.DB.prepare(
    `INSERT INTO locations (id, name, address, city, region, postal_code, phone, maps_url, lat, lng, hours, ordering_paused, sort)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
     ON CONFLICT(id) DO UPDATE SET name=?2, address=?3, city=?4, region=?5, postal_code=?6, phone=?7, maps_url=?8,
       lat=?9, lng=?10, hours=?11, ordering_paused=?12, sort=?13`,
  ).bind(...row).run();
  return json({ ok: true });
}

export async function pauseLocationRoute(ctx) {
  await guard(ctx, ANY);
  const id = cleanId(ctx.params.id);
  const body = await readJson(ctx.request, 1024);
  const paused = cleanBool(body.paused, 'paused');
  const res = await ctx.env.DB.prepare('UPDATE locations SET ordering_paused = ? WHERE id = ?').bind(paused ? 1 : 0, id).run();
  if (!res.meta.changes) throw new HttpError(404, 'not_found', 'Location not found');
  return json({ ok: true });
}

export async function listLocationsRoute(ctx) {
  await guard(ctx, ANY, { mutating: false });
  const locations = await getLocations(ctx.env.DB);
  return json({ locations: locations.map(({ id, name, ordering_paused }) => ({ id, name, ordering_paused })) });
}

// ---------- security monitoring ----------

export async function securityEventsRoute(ctx) {
  await guard(ctx, OWNER, { mutating: false });
  const hours = Math.min(Math.max(Number(ctx.url.searchParams.get('hours')) || 24, 1), 24 * 30);
  return json(await securityOverview(ctx.env.DB, { hours, limit: 200 }));
}
