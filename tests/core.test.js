// Unit tests for the money, hours, validation and security logic.
// Run with: npm test   (also runs automatically before every deploy)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { priceCart, computeTax } from '../lib/pricing.js';
import { localNow, pickupWindow } from '../lib/hours.js';
import { cleanText, normalizePhone, cleanEmail, cleanImageUrl, cleanId } from '../lib/validate.js';
import { hashPassword, verifyPassword, timingSafeEqual, hmacSha256, toHex, toBase64 } from '../lib/security.js';
import { verifyStripeEvent, verifySquareEvent, activeCardProvider } from '../lib/payments.js';
import { cleanSettingsPatch, defaultSettings } from '../lib/settings.js';
import { escapeHtml, orderEmailHtml } from '../lib/email.js';
import { match } from '../lib/router.js';
import { publicOrderView } from '../lib/orders.js';

// ---------- fixtures ----------

const settings = { ...defaultSettings(), tax_mode: 'included', tax_rate_bps: 825, max_items: 40, max_order_cents: 30000 };

function menu() {
  const groups = [
    { id: 'meat', name_en: 'Meat', type: 'single', required: true, max_select: 0, options: [{ id: 'bistek', name_en: 'Bistek', price_cents: 0 }, { id: 'trompo', name_en: 'Trompo', price_cents: 0 }] },
    { id: 'extras', name_en: 'Extras', type: 'multi', required: false, max_select: 2, options: [{ id: 'avocado', name_en: 'Avocado', price_cents: 150 }, { id: 'egg', name_en: 'Egg', price_cents: 200 }, { id: 'bacon', name_en: 'Bacon', price_cents: 150 }] },
    { id: 'size', name_en: 'Size', type: 'single', required: true, max_select: 0, options: [{ id: 'regular', name_en: 'Regular', price_cents: 0 }, { id: 'small', name_en: 'Small', price_cents: -100 }] },
  ];
  const items = [
    { id: 'tacos', name_en: 'Tacos', price_cents: 1000, modifier_groups: ['meat', 'extras'], sold_out_at: [], active: true, category_active: true },
    { id: 'fries', name_en: 'Fries', price_cents: 350, modifier_groups: [], sold_out_at: ['alton'], active: true, category_active: true },
    { id: 'hidden', name_en: 'Hidden', price_cents: 100, modifier_groups: [], sold_out_at: [], active: false, category_active: true },
    { id: 'cheetos', name_en: 'Cheetos', price_cents: 275, modifier_groups: ['size'], sold_out_at: [], active: true, category_active: true },
  ];
  return { itemsById: new Map(items.map((i) => [i.id, i])), groupsById: new Map(groups.map((g) => [g.id, g])) };
}

// ---------- pricing ----------

test('prices come from the server menu, not the browser', () => {
  const r = priceCart([{ item_id: 'tacos', qty: 2, options: ['meat:bistek', 'extras:avocado'], price_cents: 1 }], menu(), 'mission', settings);
  assert.equal(r.lines[0].unit_cents, 1150);
  assert.equal(r.total, 2300);
  assert.equal(r.count, 2);
});

test('tax included: total equals menu prices, tax portion reported', () => {
  const t = computeTax(1000, { tax_mode: 'included', tax_rate_bps: 825 });
  assert.equal(t.total, 1000);
  assert.equal(t.tax, 76); // 1000 - round(1000/1.0825)=1000-924
  assert.equal(t.included, true);
});

test('tax added: 8.25% on top', () => {
  const t = computeTax(1000, { tax_mode: 'added', tax_rate_bps: 825 });
  assert.equal(t.tax, 83);
  assert.equal(t.total, 1083);
});

test('required option group is enforced', () => {
  assert.throws(() => priceCart([{ item_id: 'tacos', qty: 1, options: [] }], menu(), 'mission', settings), /please choose "Meat"/);
});

test('single-choice group rejects two picks', () => {
  assert.throws(() => priceCart([{ item_id: 'tacos', qty: 1, options: ['meat:bistek', 'meat:trompo'] }], menu(), 'mission', settings), /Choose only one/);
});

test('multi group max_select is enforced', () => {
  assert.throws(() => priceCart([{ item_id: 'tacos', qty: 1, options: ['meat:bistek', 'extras:avocado', 'extras:egg', 'extras:bacon'] }], menu(), 'mission', settings), /up to 2/);
});

test('options from a group not attached to the item are rejected', () => {
  assert.throws(() => priceCart([{ item_id: 'tacos', qty: 1, options: ['meat:bistek', 'size:small'] }], menu(), 'mission', settings), /no longer available/);
});

test('negative option price (smaller size) works', () => {
  const r = priceCart([{ item_id: 'cheetos', qty: 1, options: ['size:small'] }], menu(), 'mission', settings);
  assert.equal(r.total, 175);
});

test('sold out at this location is rejected, other location is fine', () => {
  assert.throws(() => priceCart([{ item_id: 'fries', qty: 1, options: [] }], menu(), 'alton', settings), /sold out/);
  assert.equal(priceCart([{ item_id: 'fries', qty: 1, options: [] }], menu(), 'mission', settings).total, 350);
});

test('hidden or unknown items are rejected', () => {
  assert.throws(() => priceCart([{ item_id: 'hidden', qty: 1 }], menu(), 'mission', settings), /no longer available/);
  assert.throws(() => priceCart([{ item_id: 'nope', qty: 1 }], menu(), 'mission', settings), /no longer available/);
});

test('bad quantities are rejected', () => {
  for (const qty of [0, -1, 1.5, 21, '2', null]) {
    assert.throws(() => priceCart([{ item_id: 'fries', qty, options: [] }], menu(), 'mission', settings), /Quantity/);
  }
});

test('empty cart, too many items, too expensive', () => {
  assert.throws(() => priceCart([], menu(), 'mission', settings), /empty/);
  assert.throws(() => priceCart([{ item_id: 'fries', qty: 20 }, { item_id: 'fries', qty: 20, instructions: 'x' }, { item_id: 'cheetos', qty: 1, options: ['size:small'] }], menu(), 'mission', settings), /limited to 40 items/);
  assert.throws(() => priceCart([{ item_id: 'tacos', qty: 20, options: ['meat:bistek'] }, { item_id: 'tacos', qty: 20, options: ['meat:trompo'] }], menu(), 'mission', { ...settings, max_items: 100 }), /limited to \$300/);
});

// ---------- hours ----------

const loc = { hours: { mon: [['10:00', '21:00']], tue: [['10:00', '21:00']], wed: [['10:00', '21:00']], thu: [['10:00', '21:00']], fri: [['10:00', '21:00']], sat: [['10:00', '21:00']], sun: [] } };
const TZ = 'America/Chicago';
// 2026-10-06 is a Tuesday. CDT = UTC-5.
const at = (iso) => new Date(iso);

test('localNow converts to restaurant time', () => {
  assert.deepEqual(localNow(TZ, at('2026-10-06T19:30:00Z')), { date: '2026-10-06', dow: 'tue', minutes: 14 * 60 + 30 });
  // Winter (CST = UTC-6)
  assert.deepEqual(localNow(TZ, at('2026-01-05T16:00:00Z')), { date: '2026-01-05', dow: 'mon', minutes: 10 * 60 });
});

test('open: ASAP + slots every 15 min until 15 min before close', () => {
  const w = pickupWindow(loc, settings, TZ, at('2026-10-06T19:32:00Z')); // 2:32 PM
  assert.equal(w.open_now, true);
  assert.equal(w.asap, '14:52');
  assert.equal(w.slots[0], '15:00');
  assert.equal(w.slots.at(-1), '20:45');
});

test('before opening: no ASAP, slots start at open + prep time', () => {
  const w = pickupWindow(loc, settings, TZ, at('2026-10-06T13:00:00Z')); // 8 AM
  assert.equal(w.open_now, false);
  assert.equal(w.asap, null);
  assert.equal(w.slots[0], '10:30');
  assert.deepEqual(w.next_open, { date: '2026-10-06', dow: 'tue', time: '10:00' });
});

test('right before closing: no ASAP and no slots', () => {
  const w = pickupWindow(loc, settings, TZ, at('2026-10-07T01:40:00Z')); // Tue 8:40 PM
  assert.equal(w.asap, null);
  assert.deepEqual(w.slots, []);
});

test('Sunday closed: next open is Monday 10 AM', () => {
  const w = pickupWindow(loc, settings, TZ, at('2026-10-11T18:00:00Z')); // Sunday 1 PM
  assert.equal(w.open_now, false);
  assert.deepEqual(w.slots, []);
  assert.deepEqual(w.next_open, { date: '2026-10-12', dow: 'mon', time: '10:00' });
});

test('holiday closure blocks ordering that day', () => {
  const w = pickupWindow(loc, { ...settings, closures: ['2026-10-06'] }, TZ, at('2026-10-06T19:30:00Z'));
  assert.equal(w.closed_today, true);
  assert.equal(w.asap, null);
  assert.deepEqual(w.slots, []);
  assert.equal(w.next_open.date, '2026-10-07');
});

// ---------- validation ----------

test('phone numbers normalize, junk is rejected', () => {
  assert.equal(normalizePhone('956-555-1234'), '(956) 555-1234');
  assert.equal(normalizePhone('+1 (956) 555 1234'), '(956) 555-1234');
  assert.throws(() => normalizePhone('555-1234'));
  assert.throws(() => normalizePhone('(056) 555-1234'));
});

test('text is trimmed, control chars stripped, length enforced', () => {
  assert.equal(cleanText('  Ana\u0000‮  Lopez ', 60), 'Ana Lopez');
  assert.throws(() => cleanText('x'.repeat(61), 60));
  assert.throws(() => cleanText('', 60, { required: true }));
  assert.throws(() => cleanText({}, 60));
});

test('emails', () => {
  assert.equal(cleanEmail(''), '');
  assert.equal(cleanEmail('Ana@Example.com'), 'ana@example.com');
  assert.throws(() => cleanEmail('not-an-email'));
  assert.throws(() => cleanEmail('a@b.com<script>'));
});

test('image URLs block javascript: and path tricks', () => {
  assert.equal(cleanImageUrl('/images/a.webp'), '/images/a.webp');
  assert.equal(cleanImageUrl('https://cdn.example.com/x.jpg'), 'https://cdn.example.com/x.jpg');
  assert.throws(() => cleanImageUrl('javascript:alert(1)'));
  assert.throws(() => cleanImageUrl('http://insecure.com/x.jpg'));
  assert.throws(() => cleanImageUrl('/images/../admin'));
  assert.throws(() => cleanImageUrl('//evil.example/x.png'));
  assert.throws(() => cleanImageUrl('data:image/svg+xml,<svg onload=alert(1)>'));
});

test('ids are slug-only', () => {
  assert.equal(cleanId('mega-burger'), 'mega-burger');
  assert.throws(() => cleanId("x'; DROP TABLE items;--"));
  assert.throws(() => cleanId('Has Spaces'));
});

test('unknown settings are rejected, known ones validated', () => {
  assert.throws(() => cleanSettingsPatch({ is_admin: true }), /Unknown setting/);
  assert.throws(() => cleanSettingsPatch(JSON.parse('{"__proto__":{"x":1}}')), /Unknown setting/);
  assert.throws(() => cleanSettingsPatch({ toString: 'x' }), /Unknown setting/);
  assert.throws(() => cleanSettingsPatch({ tax_rate_bps: 99999 }));
  assert.throws(() => cleanSettingsPatch({ closures: ['next tuesday'] }));
  assert.deepEqual(cleanSettingsPatch({ closures: ['2026-12-25', '2026-12-25', '2026-01-01'] }), { closures: ['2026-01-01', '2026-12-25'] });
});

// ---------- security ----------

test('password hashing round-trips and rejects wrong passwords', async () => {
  const h = await hashPassword('correct horse battery', 1000);
  assert.match(h, /^pbkdf2\$1000\$/);
  assert.equal(await verifyPassword('correct horse battery', h), true);
  assert.equal(await verifyPassword('wrong', h), false);
  assert.equal(await verifyPassword('x', 'garbage'), false);
});

test('timingSafeEqual', () => {
  assert.equal(timingSafeEqual('abc', 'abc'), true);
  assert.equal(timingSafeEqual('abc', 'abd'), false);
  assert.equal(timingSafeEqual('abc', 'abcd'), false);
  assert.equal(timingSafeEqual(undefined, 'a'), false);
});

test('Stripe webhook signatures: valid accepted, forged/stale rejected', async () => {
  const secret = 'whsec_test';
  const body = JSON.stringify({ type: 'checkout.session.completed' });
  const t = 1_800_000_000;
  const sig = toHex(await hmacSha256(secret, `${t}.${body}`));
  const ev = await verifyStripeEvent(body, `t=${t},v1=${sig}`, secret, t + 10);
  assert.equal(ev.type, 'checkout.session.completed');
  await assert.rejects(verifyStripeEvent(body, `t=${t},v1=${'0'.repeat(64)}`, secret, t));
  await assert.rejects(verifyStripeEvent(body, `t=${t},v1=${sig}`, secret, t + 3600), /Stale/);
  await assert.rejects(verifyStripeEvent(body.replace('completed', 'expired'), `t=${t},v1=${sig}`, secret, t));
  await assert.rejects(verifyStripeEvent(body, null, secret, t));
});

test('Square webhook signatures', async () => {
  const key = 'sq_key';
  const url = 'https://x.pages.dev/api/webhooks/square';
  const body = '{"type":"payment.updated"}';
  const sig = toBase64(await hmacSha256(key, url + body));
  assert.equal((await verifySquareEvent(body, sig, key, url)).type, 'payment.updated');
  await assert.rejects(verifySquareEvent(body, sig, key, 'https://evil.example/api/webhooks/square'));
  await assert.rejects(verifySquareEvent(body, 'AAAA', key, url));
});

test('card payments only active when switched on AND keys are configured', () => {
  const env = { STRIPE_SECRET_KEY: 'sk', STRIPE_WEBHOOK_SECRET: 'wh' };
  assert.equal(activeCardProvider(env, { allow_card: false, card_provider: 'stripe' }), '');
  assert.equal(activeCardProvider({}, { allow_card: true, card_provider: 'stripe' }), '');
  assert.equal(activeCardProvider(env, { allow_card: true, card_provider: 'stripe' }), 'stripe');
  assert.equal(activeCardProvider(env, { allow_card: true, card_provider: 'square' }), '');
});

test('order emails escape customer text', () => {
  assert.equal(escapeHtml('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');
  const html = orderEmailHtml({
    num: 1, lines: [{ qty: 1, name_en: 'Taco', options: [], instructions: '<script>', line_cents: 100 }],
    pickup_asap: false, pickup_time: '12:00', pickup_date: '2026-10-06', customer_name: '<b>x</b>', customer_phone: '(956) 555-1234',
    payment_method: 'pickup', notes: '"><svg>', total_cents: 100, tax_included: true,
  }, 'Mission', { name: 'Y' });
  assert.ok(!html.includes('<script>') && !html.includes('<b>x</b>') && !html.includes('<svg>'));
});

test('customer status view hides phone/email/payment internals', () => {
  const v = publicOrderView({
    num: 5, token: 'secret', status: 'new', customer_name: 'Ana Lopez', customer_phone: '(956) 555-1234', customer_email: 'a@b.co',
    lines: [{ name_en: 'Taco', name_es: 'Taco', qty: 1, line_cents: 100, unit_cents: 100, options: [{ group: 'g', id: 'o', name_en: 'O', name_es: 'O', price_cents: 0 }], instructions: '' }],
    notes: '', subtotal_cents: 100, tax_cents: 8, total_cents: 100, tax_included: true, pickup_date: 'd', pickup_time: '12:00', pickup_asap: false,
    payment_method: 'card', payment_status: 'paid', payment_ref: 'cs_123', checkout_url: 'https://pay', created_at: 1,
  }, null);
  const json = JSON.stringify(v);
  for (const secret of ['555-1234', 'a@b.co', 'cs_123', 'https://pay', 'Lopez', '"token"']) assert.ok(!json.includes(secret), secret);
  assert.equal(v.first_name, 'Ana');
});

// ---------- routing ----------

test('router matches routes and params', () => {
  assert.equal(match('GET', '/api/menu').handler.name, 'getMenuRoute');
  assert.equal(match('GET', '/api/orders/abc123').params.token, 'abc123');
  assert.equal(match('POST', '/api/admin/orders/42/status').params.num, '42');
  assert.equal(match('DELETE', '/api/menu').handler, null);
  assert.equal(match('DELETE', '/api/menu').pathMatched, true);
  assert.equal(match('GET', '/api/nope').pathMatched, false);
});
