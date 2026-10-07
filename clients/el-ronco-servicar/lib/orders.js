// Order records: shaping for customers vs staff, and payment state changes.
import { parseJson } from './db.js';
import { sendOrderEmail } from './email.js';

export const KITCHEN_STATUSES = ['new', 'preparing', 'ready', 'completed', 'cancelled'];

export function rowToOrder(r) {
  return {
    num: r.num,
    token: r.token,
    location_id: r.location_id,
    status: r.status,
    customer_name: r.customer_name,
    customer_phone: r.customer_phone,
    customer_email: r.customer_email,
    notes: r.notes,
    lines: parseJson(r.lines, []),
    subtotal_cents: r.subtotal_cents,
    tax_cents: r.tax_cents,
    total_cents: r.total_cents,
    tax_included: !!r.tax_included,
    pickup_date: r.pickup_date,
    pickup_time: r.pickup_time,
    pickup_asap: !!r.pickup_asap,
    payment_method: r.payment_method,
    payment_status: r.payment_status,
    payment_provider: r.payment_provider,
    payment_ref: r.payment_ref,
    checkout_url: r.checkout_url,
    lang: r.lang,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

/** What the customer's status page may see. No phone/email, first name only. */
export function publicOrderView(order, location) {
  return {
    num: order.num,
    status: order.status,
    first_name: order.customer_name.split(' ')[0],
    lines: order.lines.map(({ name_en, name_es, qty, line_cents, options, instructions }) => ({
      name_en, name_es, qty, line_cents, instructions,
      options: options.map(({ name_en: e, name_es: s }) => ({ name_en: e, name_es: s })),
    })),
    notes: order.notes,
    subtotal_cents: order.subtotal_cents,
    tax_cents: order.tax_cents,
    total_cents: order.total_cents,
    tax_included: order.tax_included,
    pickup_date: order.pickup_date,
    pickup_time: order.pickup_time,
    pickup_asap: order.pickup_asap,
    payment_method: order.payment_method,
    payment_status: order.payment_status,
    checkout_url: order.status === 'awaiting_payment' ? order.checkout_url : '',
    location: location ? {
      name: location.name, address: location.address, city: location.city, region: location.region,
      phone: location.phone, maps_url: location.maps_url,
    } : null,
    created_at: order.created_at,
  };
}

/** Staff view: everything except payment internals. */
export function adminOrderView(order) {
  const { token, payment_ref, checkout_url, ...rest } = order;
  return rest;
}

export async function getOrderByToken(db, token) {
  const r = await db.prepare('SELECT * FROM orders WHERE token = ?').bind(token).first();
  return r ? rowToOrder(r) : null;
}

/**
 * Called from a verified payment webhook. Only moves awaiting_payment → new
 * (idempotent: replayed webhooks do nothing) and only if the amount matches.
 */
export async function markOrderPaid(ctx, { where, value, amountCents, settings, business, locationName }) {
  const db = ctx.env.DB;
  const column = where === 'token' ? 'token' : 'payment_ref';
  const r = await db.prepare(`SELECT * FROM orders WHERE ${column} = ?`).bind(value).first();
  if (!r) return false;
  const order = rowToOrder(r);
  if (order.status !== 'awaiting_payment') return false;
  if (amountCents !== order.total_cents) {
    console.error(`Payment amount mismatch for order ${order.num}: got ${amountCents}, expected ${order.total_cents}`);
    return false;
  }
  const res = await db.prepare(
    `UPDATE orders SET status = 'new', payment_status = 'paid', updated_at = ?
     WHERE num = ? AND status = 'awaiting_payment'`,
  ).bind(Date.now(), order.num).run();
  if (!res.meta || res.meta.changes !== 1) return false;
  const name = typeof locationName === 'function' ? await locationName(order.location_id) : locationName;
  ctx.waitUntil(sendOrderEmail(ctx.env, settings, business, { ...order, status: 'new', payment_status: 'paid' }, name));
  return true;
}

export async function markOrderExpired(db, column, value) {
  const col = column === 'token' ? 'token' : 'payment_ref';
  await db.prepare(
    `UPDATE orders SET status = 'cancelled', payment_status = 'expired', updated_at = ?
     WHERE ${col} = ? AND status = 'awaiting_payment'`,
  ).bind(Date.now(), value).run();
}
