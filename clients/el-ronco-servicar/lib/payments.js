// Optional online card payments through Stripe Checkout or Square Payment Links.
// Card numbers never touch this site: customers pay on Stripe's/Square's own
// secure page, and we only trust a payment after a signed webhook confirms it.
import { HttpError } from './http.js';
import { hmacSha256, timingSafeEqual, toBase64, toHex } from './security.js';

/** Which provider is usable right now, or '' if card payments are off/misconfigured. */
export function activeCardProvider(env, settings) {
  if (!settings.allow_card) return '';
  if (settings.card_provider === 'stripe' && env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET) return 'stripe';
  if (settings.card_provider === 'square' && env.SQUARE_ACCESS_TOKEN && env.SQUARE_LOCATION_ID && env.SQUARE_WEBHOOK_SIGNATURE_KEY) return 'square';
  return '';
}

export function providerStatus(env) {
  return {
    stripe: !!(env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET),
    square: !!(env.SQUARE_ACCESS_TOKEN && env.SQUARE_LOCATION_ID && env.SQUARE_WEBHOOK_SIGNATURE_KEY),
  };
}

function lineLabel(line) {
  const opts = line.options.map((o) => o.name_en).join(', ');
  return (opts ? `${line.name_en} (${opts})` : line.name_en).slice(0, 250);
}

/** Creates a hosted checkout page. Returns { url, ref }. */
export async function createCheckout(provider, env, { order, business, origin }) {
  const statusUrl = `${origin}/order.html?t=${encodeURIComponent(order.token)}`;
  if (provider === 'stripe') return stripeCheckout(env, order, business, statusUrl);
  if (provider === 'square') return squareCheckout(env, order, business, statusUrl);
  throw new HttpError(400, 'card_unavailable', 'Card payments are not available right now');
}

// ---------- Stripe ----------

async function stripeCheckout(env, order, business, statusUrl) {
  const form = new URLSearchParams();
  form.set('mode', 'payment');
  form.set('success_url', `${statusUrl}&paid=1`);
  form.set('cancel_url', `${statusUrl}&canceled=1`);
  form.set('client_reference_id', String(order.num));
  form.set('metadata[order_token]', order.token);
  form.set('payment_intent_data[metadata][order_token]', order.token);
  form.set('expires_at', String(Math.floor(Date.now() / 1000) + 31 * 60));
  form.set('locale', order.lang === 'es' ? 'es' : 'en');
  order.lines.forEach((line, i) => {
    form.set(`line_items[${i}][quantity]`, String(line.qty));
    form.set(`line_items[${i}][price_data][currency]`, 'usd');
    form.set(`line_items[${i}][price_data][unit_amount]`, String(line.unit_cents));
    form.set(`line_items[${i}][price_data][product_data][name]`, lineLabel(line));
  });
  if (!order.tax_included && order.tax_cents > 0) {
    const i = order.lines.length;
    form.set(`line_items[${i}][quantity]`, '1');
    form.set(`line_items[${i}][price_data][currency]`, 'usd');
    form.set(`line_items[${i}][price_data][unit_amount]`, String(order.tax_cents));
    form.set(`line_items[${i}][price_data][product_data][name]`, 'Sales tax');
  }

  const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Idempotency-Key': `order-${order.token}`,
    },
    body: form,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.url) {
    console.error('Stripe checkout failed', res.status, data && data.error && data.error.message);
    throw new HttpError(502, 'payment_provider_error', 'Card checkout is unavailable. Please choose pay at pickup.');
  }
  return { url: data.url, ref: data.id };
}

/** Verifies the Stripe-Signature header. Returns the parsed event or throws. */
export async function verifyStripeEvent(rawBody, header, secret, nowSec = Math.floor(Date.now() / 1000)) {
  if (!header || !secret) throw new HttpError(400, 'bad_signature', 'Missing signature');
  let t = '';
  const sigs = [];
  for (const part of header.split(',')) {
    const [k, v] = part.split('=');
    if (k === 't') t = v;
    if (k === 'v1' && v) sigs.push(v);
  }
  if (!/^\d+$/.test(t) || Math.abs(nowSec - Number(t)) > 300) throw new HttpError(400, 'bad_signature', 'Stale signature');
  const expected = toHex(await hmacSha256(secret, `${t}.${rawBody}`));
  if (!sigs.some((s) => timingSafeEqual(s, expected))) throw new HttpError(400, 'bad_signature', 'Bad signature');
  return JSON.parse(rawBody);
}

// ---------- Square ----------

function squareBase(env) {
  return env.SQUARE_ENV === 'production' ? 'https://connect.squareup.com' : 'https://connect.squareupsandbox.com';
}

async function squareCheckout(env, order, business, statusUrl) {
  const body = {
    idempotency_key: `order-${order.token}`.slice(0, 45),
    quick_pay: {
      name: `${business.name || 'Online'} order #${order.num}`.slice(0, 255),
      price_money: { amount: order.total_cents, currency: 'USD' },
      location_id: env.SQUARE_LOCATION_ID,
    },
    checkout_options: { redirect_url: `${statusUrl}&paid=1`, ask_for_shipping_address: false },
    payment_note: `Order #${order.num}`,
  };
  const res = await fetch(`${squareBase(env)}/v2/online-checkout/payment-links`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.SQUARE_ACCESS_TOKEN}`,
      'Content-Type': 'application/json',
      'Square-Version': '2025-01-23',
    },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  const link = data.payment_link;
  if (!res.ok || !link || !link.url || !link.order_id) {
    console.error('Square checkout failed', res.status, JSON.stringify(data.errors || []));
    throw new HttpError(502, 'payment_provider_error', 'Card checkout is unavailable. Please choose pay at pickup.');
  }
  // Square creates its own order; we match the webhook on that order id.
  return { url: link.url, ref: link.order_id };
}

/** Square signs HMAC-SHA256(key, notificationUrl + body), base64. */
export async function verifySquareEvent(rawBody, header, key, notificationUrl) {
  if (!header || !key) throw new HttpError(400, 'bad_signature', 'Missing signature');
  const expected = toBase64(await hmacSha256(key, notificationUrl + rawBody));
  if (!timingSafeEqual(header, expected)) throw new HttpError(400, 'bad_signature', 'Bad signature');
  return JSON.parse(rawBody);
}
