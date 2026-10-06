// Public API: menu, pickup times, placing orders, order status.
import { HttpError, json, readJson, clientIp, assertSameOrigin } from '../http.js';
import { cleanText, cleanEmail, normalizePhone, cleanTime, bad } from '../validate.js';
import { getSettings, getLocations, getLocation, getMenu, getMenuIndex } from '../db.js';
import { pickupWindow } from '../hours.js';
import { priceCart } from '../pricing.js';
import { enforce, cleanup } from '../ratelimit.js';
import { randomToken } from '../security.js';
import { activeCardProvider, createCheckout } from '../payments.js';
import { sendOrderEmail } from '../email.js';
import { getOrderByToken, publicOrderView } from '../orders.js';

const TOKEN_RE = /^[A-Za-z0-9_-]{20,64}$/;

function tzOf(business) {
  return business.timezone || 'America/Chicago';
}

function publicLocation(loc, settings, business, now) {
  const pickup = pickupWindow(loc, settings, tzOf(business), now);
  const { sort, ordering_paused, ...rest } = loc;
  return {
    ...rest,
    ordering_paused,
    pickup,
    accepting_orders: settings.ordering_enabled && !ordering_paused && (pickup.asap !== null || pickup.slots.length > 0),
  };
}

export async function getMenuRoute({ env }) {
  const db = env.DB;
  const [{ settings, business }, locations, menu] = await Promise.all([getSettings(db), getLocations(db), getMenu(db)]);
  const now = new Date();
  return json({
    business,
    settings: {
      ordering_enabled: settings.ordering_enabled,
      tax_mode: settings.tax_mode,
      tax_rate_bps: settings.tax_rate_bps,
      allow_pay_at_pickup: settings.allow_pay_at_pickup,
      card_enabled: activeCardProvider(env, settings) !== '',
      announcement_en: settings.announcement_en,
      announcement_es: settings.announcement_es,
      max_items: settings.max_items,
      turnstile_site_key: env.TURNSTILE_SECRET ? settings.turnstile_site_key : '',
    },
    locations: locations.map((l) => publicLocation(l, settings, business, now)),
    menu,
  });
}

export async function getPickupRoute({ env, url }) {
  const id = url.searchParams.get('location') || '';
  const loc = await getLocation(env.DB, id);
  if (!loc) throw new HttpError(404, 'not_found', 'Location not found');
  const { settings, business } = await getSettings(env.DB);
  return json(publicLocation(loc, settings, business, new Date()));
}

async function verifyTurnstile(env, token, ip) {
  if (typeof token !== 'string' || !token || token.length > 2048) return false;
  const form = new FormData();
  form.append('secret', env.TURNSTILE_SECRET);
  form.append('response', token);
  form.append('remoteip', ip);
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form });
    const data = await res.json();
    return data.success === true;
  } catch {
    return false;
  }
}

export async function createOrderRoute(ctx) {
  const { env, request } = ctx;
  const db = env.DB;
  assertSameOrigin(request);
  const ip = clientIp(request);
  if (Math.random() < 0.05) ctx.waitUntil(cleanup(db));
  await enforce(db, `order:${ip}`, 12, 10 * 60 * 1000, 'Too many orders from this device. Please call the restaurant.');

  const body = await readJson(request);
  if (body.website) throw bad('website', 'Invalid request'); // honeypot field bots fill in

  const { settings, business } = await getSettings(db);
  if (!settings.ordering_enabled) throw new HttpError(409, 'ordering_closed', 'Online ordering is turned off right now. Please call us!');

  if (env.TURNSTILE_SECRET && settings.turnstile_site_key) {
    if (!(await verifyTurnstile(env, body.turnstile_token, ip))) {
      throw new HttpError(400, 'captcha_failed', 'Please complete the "I am human" check and try again.');
    }
  }

  const location = await getLocation(db, typeof body.location_id === 'string' ? body.location_id : '');
  if (!location) throw bad('location_id', 'Please choose a pickup location');
  if (location.ordering_paused) {
    throw new HttpError(409, 'location_paused', `${location.name} is not taking online orders right now. Please call ${location.phone || 'us'}.`);
  }

  const slotInfo = pickupWindow(location, settings, tzOf(business));
  let pickupTime;
  let asap = 0;
  if (body.pickup === 'asap') {
    if (!slotInfo.asap) throw new HttpError(409, 'pickup_unavailable', 'ASAP pickup is not available right now. Please pick a time.');
    pickupTime = slotInfo.asap;
    asap = 1;
  } else {
    pickupTime = cleanTime(body.pickup, 'pickup');
    if (!slotInfo.slots.includes(pickupTime)) {
      throw new HttpError(409, 'pickup_unavailable', 'That pickup time is no longer available. Please choose another.');
    }
  }

  const customer = body.customer && typeof body.customer === 'object' ? body.customer : {};
  const name = cleanText(customer.name, 60, { field: 'name', required: true });
  const phone = normalizePhone(customer.phone);
  const email = cleanEmail(customer.email);
  const notes = cleanText(body.notes, 300, { field: 'notes', multiline: true });
  const lang = body.lang === 'es' ? 'es' : 'en';

  const priced = priceCart(body.items, await getMenuIndex(db), location.id, settings);

  let paymentMethod;
  let provider = '';
  if (body.payment === 'card') {
    provider = activeCardProvider(env, settings);
    if (!provider) throw new HttpError(409, 'card_unavailable', 'Card payment is not available. Please choose pay at pickup.');
    paymentMethod = 'card';
  } else if (body.payment === 'pickup' && settings.allow_pay_at_pickup) {
    paymentMethod = 'pickup';
  } else {
    throw bad('payment', 'Please choose a payment option');
  }

  const now = Date.now();
  const token = randomToken(24);
  const status = paymentMethod === 'card' ? 'awaiting_payment' : 'new';
  const inserted = await db.prepare(
    `INSERT INTO orders (token, location_id, status, customer_name, customer_phone, customer_email, notes, lines,
       subtotal_cents, tax_cents, total_cents, tax_included, pickup_date, pickup_time, pickup_asap,
       payment_method, payment_status, payment_provider, lang, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING num`,
  ).bind(
    token, location.id, status, name, phone, email, notes, JSON.stringify(priced.lines),
    priced.subtotal, priced.tax, priced.total, priced.included ? 1 : 0, slotInfo.date, pickupTime, asap,
    paymentMethod, paymentMethod === 'card' ? 'pending' : 'unpaid', provider, lang, now, now,
  ).first();

  const order = {
    num: inserted.num, token, location_id: location.id, status, customer_name: name, customer_phone: phone,
    customer_email: email, notes, lines: priced.lines, subtotal_cents: priced.subtotal, tax_cents: priced.tax,
    total_cents: priced.total, tax_included: priced.included, pickup_date: slotInfo.date, pickup_time: pickupTime,
    pickup_asap: !!asap, payment_method: paymentMethod, lang,
  };

  if (paymentMethod === 'card') {
    try {
      const origin = new URL(request.url).origin;
      const checkout = await createCheckout(provider, env, { order, business, origin });
      await db.prepare('UPDATE orders SET payment_ref = ?, checkout_url = ?, updated_at = ? WHERE num = ?')
        .bind(checkout.ref, checkout.url, Date.now(), order.num).run();
      return json({ token, num: order.num, checkout_url: checkout.url }, 201);
    } catch (err) {
      await db.prepare(`UPDATE orders SET status = 'cancelled', payment_status = 'expired', updated_at = ? WHERE num = ?`)
        .bind(Date.now(), order.num).run();
      throw err;
    }
  }

  ctx.waitUntil(sendOrderEmail(env, settings, business, order, location.name));
  return json({ token, num: order.num }, 201);
}

export async function getOrderRoute({ env, params }) {
  if (!TOKEN_RE.test(params.token)) throw new HttpError(404, 'not_found', 'Order not found');
  const order = await getOrderByToken(env.DB, params.token);
  if (!order) throw new HttpError(404, 'not_found', 'Order not found');
  const location = await getLocation(env.DB, order.location_id);
  return json(publicOrderView(order, location));
}
