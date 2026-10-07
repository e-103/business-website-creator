// Public site: menu, cart, checkout. Prices shown here are for display only;
// the server recalculates everything when the order is placed.
import { initLang, setLang, lang, t, pick, applyStatic } from './i18n.js';
import { el, $, money, time12, api, store, toast, yearsSince } from './util.js';

const CART_KEY = 'yy_cart_v1';
const LOC_KEY = 'yy_location';
const DAY_ORDER = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const DOW = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const state = {
  data: null,
  items: new Map(),
  groups: new Map(),
  locationId: '',
  cart: { lines: [] },
  checkout: { pickup: '', payment: '', submitting: false, slotsFor: '', error: '' },
};

// ---------- boot ----------

initLang();
document.addEventListener('DOMContentLoaded', boot);

async function boot() {
  $('#year').textContent = new Date().getFullYear();
  refreshStatic();
  bindChrome();
  state.cart = sanitizeCartShape(store(CART_KEY));
  try {
    await loadMenu();
  } catch {
    $('#menu-root').replaceChildren(el('p', { class: 'menu-error', text: t('menu.error') }));
    $('#menu-root').setAttribute('aria-busy', 'false');
    return;
  }
  renderAll();
  // Refresh open/closed + sold-out info every 2 minutes while the page is open.
  setInterval(async () => { try { await loadMenu(); renderAll(); } catch { /* keep last data */ } }, 120000);
}

function yearsVar() {
  const founded = (state.data && state.data.business.founded) || 1996;
  return { years: yearsSince(founded) };
}

function refreshStatic() {
  applyStatic(document, yearsVar());
  document.querySelectorAll('[data-years]').forEach((n) => { n.textContent = yearsVar().years; });
  const btn = $('#lang-toggle');
  btn.textContent = lang() === 'es' ? 'EN' : 'ES';
  btn.setAttribute('aria-label', lang() === 'es' ? 'Switch to English' : 'Cambiar a español');
}

function bindChrome() {
  $('#lang-toggle').addEventListener('click', () => {
    setLang(lang() === 'es' ? 'en' : 'es');
    refreshStatic();
    if (state.data) renderAll();
    if ($('#cart-dialog').open) renderCart();
  });
  $('#cart-btn').addEventListener('click', openCart);
  $('#mobile-cart').addEventListener('click', openCart);
  $('#cart-close').addEventListener('click', () => $('#cart-dialog').close());
  for (const d of [$('#cart-dialog'), $('#item-dialog')]) {
    // Click on the dimmed backdrop closes the sheet.
    d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
  }
}

async function loadMenu() {
  const data = await api('/api/menu');
  state.data = data;
  state.items = new Map(data.menu.items.map((i) => [i.id, i]));
  state.groups = new Map(data.menu.modifier_groups.map((g) => [g.id, g]));
  const saved = store(LOC_KEY);
  const ids = data.locations.map((l) => l.id);
  if (!ids.includes(state.locationId)) {
    state.locationId = ids.includes(saved) ? saved : (data.locations.find((l) => l.accepting_orders) || data.locations[0] || {}).id || '';
  }
  pruneCart();
}

function currentLocation() {
  return state.data.locations.find((l) => l.id === state.locationId);
}

function renderAll() {
  refreshStatic();
  renderAnnouncement();
  renderStatusChips();
  renderLocPicker();
  renderOrderStatus();
  renderMenu();
  renderLocations();
  renderCartBadge();
  const taxNote = state.data.settings.tax_mode === 'included' ? t('menu.taxIncluded') : t('menu.taxAdded');
  $('#tax-note').textContent = taxNote;
}

// ---------- hours / status text ----------

function dayLabel(location, nextOpen) {
  const today = location.pickup.date;
  const diff = Math.round((Date.parse(`${nextOpen.date}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86400000);
  if (diff === 0) return t('day.today');
  if (diff === 1) return t('day.tomorrow');
  return t(`day.${nextOpen.dow}`);
}

function openText(location) {
  const p = location.pickup;
  if (p.open_now && p.today_hours.length) {
    const current = p.today_hours.find(([o, c]) => p.now >= o && p.now < c) || p.today_hours[p.today_hours.length - 1];
    return { open: true, text: t('order.openUntil', { time: time12(current[1]) }) };
  }
  if (p.next_open) return { open: false, text: t('order.closedOpens', { day: dayLabel(location, p.next_open), time: time12(p.next_open.time) }) };
  return { open: false, text: t('order.closed') };
}

function renderAnnouncement() {
  const msg = pick(state.data.settings, 'announcement');
  const bar = $('#announce');
  bar.textContent = msg;
  bar.hidden = !msg;
}

function renderStatusChips() {
  const list = $('#status-chips');
  list.replaceChildren(...state.data.locations.map((l) => {
    const s = openText(l);
    return el('li', { class: `chip ${s.open ? 'chip-open' : 'chip-closed'}` },
      el('span', { class: 'dot', 'aria-hidden': 'true' }),
      el('strong', { text: l.name }), ` · ${s.text}`);
  }));
}

function renderLocPicker() {
  const wrap = $('#loc-options');
  wrap.replaceChildren(...state.data.locations.map((l) => {
    const id = `loc-${l.id}`;
    const input = el('input', { type: 'radio', name: 'loc', id, value: l.id, checked: l.id === state.locationId });
    input.addEventListener('change', () => selectLocation(l.id));
    return el('label', { class: 'loc-option', for: id }, input, el('span', { text: l.name }));
  }));
}

function selectLocation(id) {
  state.locationId = id;
  store(LOC_KEY, id);
  state.checkout.pickup = '';
  renderLocPicker();
  renderOrderStatus();
  renderMenu();
  renderCartBadge();
  if ($('#cart-dialog').open) renderCart();
}

function renderOrderStatus() {
  const loc = currentLocation();
  const node = $('#order-status');
  if (!loc) { node.textContent = ''; return; }
  const s = state.data.settings;
  let text;
  let cls = 'order-status';
  if (!s.ordering_enabled) { text = t('order.off'); cls += ' warn'; }
  else if (loc.ordering_paused) { text = t('order.paused', { phone: loc.phone || '' }); cls += ' warn'; }
  else if (loc.pickup.asap) {
    text = `${openText(loc).text} · ${t('order.ready', { min: minutesBetween(loc.pickup.now, loc.pickup.asap) })}`;
  } else if (loc.pickup.slots.length) text = t('order.laterOnly');
  else { text = `${openText(loc).text}. ${t('order.closedNow')}`; cls += ' warn'; }
  node.className = cls;
  node.textContent = text;
}

function minutesBetween(a, b) {
  const m = (s) => { const [h, mm] = s.split(':').map(Number); return h * 60 + mm; };
  return m(b) - m(a);
}

// ---------- menu ----------

function isSoldOut(item) {
  return item.sold_out_at.includes(state.locationId);
}

function renderMenu() {
  const { categories, items } = state.data.menu;
  const root = $('#menu-root');
  const tabs = $('#cat-tabs');
  const sections = [];

  const featured = items.filter((i) => i.featured);
  if (featured.length) {
    sections.push(el('section', { class: 'menu-cat', id: 'cat-featured', 'aria-labelledby': 'h-featured' },
      el('h3', { id: 'h-featured', class: 'cat-title', text: t('menu.featured') }),
      el('div', { class: 'featured-row' }, featured.map((i) => itemCard(i, true)))));
  }

  for (const c of categories) {
    const catItems = items.filter((i) => i.category_id === c.id);
    if (!catItems.length) continue;
    const note = pick(c, 'note');
    sections.push(el('section', { class: 'menu-cat', id: `cat-${c.id}`, 'aria-labelledby': `h-${c.id}` },
      el('h3', { id: `h-${c.id}`, class: 'cat-title', text: pick(c, 'name') }),
      note ? el('p', { class: 'cat-note', text: note }) : null,
      el('div', { class: 'item-grid' }, catItems.map((i) => itemCard(i, false)))));
  }

  tabs.replaceChildren(...[
    featured.length ? { id: 'featured', label: t('menu.featured') } : null,
    ...categories.filter((c) => items.some((i) => i.category_id === c.id)).map((c) => ({ id: c.id, label: pick(c, 'name') })),
  ].filter(Boolean).map((c) => el('a', { href: `#cat-${c.id}`, class: 'cat-tab', text: c.label })));

  root.replaceChildren(...sections);
  root.setAttribute('aria-busy', 'false');
}

function itemCard(item, featured) {
  const soldOut = isSoldOut(item);
  const name = pick(item, 'name');
  const desc = pick(item, 'desc');
  const btn = el('button', {
    type: 'button',
    class: `item-card${featured ? ' item-featured' : ''}${soldOut ? ' is-soldout' : ''}${item.image ? ' has-img' : ''}`,
    disabled: soldOut,
    'aria-label': `${name}, ${money(item.price_cents)}${soldOut ? `, ${t('menu.soldOut')}` : ''}`,
  },
  item.image ? el('img', { class: 'item-img', src: item.image, alt: '', loading: 'lazy', width: 300, height: 300 }) : null,
  el('span', { class: 'item-body' },
    el('span', { class: 'item-name', text: name }),
    desc ? el('span', { class: 'item-desc', text: desc }) : null,
    el('span', { class: 'item-foot' },
      el('span', { class: 'item-price', text: money(item.price_cents) }),
      soldOut ? el('span', { class: 'badge-soldout', text: t('menu.soldOut') })
        : el('span', { class: 'item-add', 'aria-hidden': 'true', text: '+' }))));
  btn.addEventListener('click', () => {
    if (item.modifier_groups.length === 0) {
      addToCart({ item_id: item.id, qty: 1, options: [], instructions: '' });
    } else {
      openItem(item);
    }
  });
  return btn;
}

// ---------- item dialog ----------

function openItem(item, line = null) {
  const dialog = $('#item-dialog');
  const groupsRoot = $('#item-groups');
  const selected = new Set(line ? line.options : []);
  let qty = line ? line.qty : 1;

  $('#item-title').textContent = pick(item, 'name');
  $('#item-desc').textContent = pick(item, 'desc');
  const img = $('#item-img');
  img.hidden = !item.image;
  if (item.image) img.src = item.image;
  $('#item-instructions').value = line ? line.instructions : '';
  $('#item-error').hidden = true;

  const groups = item.modifier_groups.map((id) => state.groups.get(id)).filter(Boolean);
  groupsRoot.replaceChildren(...groups.map((g) => {
    const hint = g.required ? (g.type === 'single' ? `${t('item.required')} · ${t('item.chooseOne')}` : t('item.required'))
      : (g.max_select ? t('item.upTo', { n: g.max_select }) : t('item.optional'));
    return el('fieldset', { class: 'opt-group', dataset: { group: g.id } },
      el('legend', {}, el('span', { text: pick(g, 'name') }), el('small', { text: hint })),
      g.options.map((o) => {
        const key = `${g.id}:${o.id}`;
        const input = el('input', {
          type: g.type === 'single' ? 'radio' : 'checkbox',
          name: `g-${g.id}`, value: key, checked: selected.has(key),
        });
        input.addEventListener('change', () => {
          if (g.type === 'single') g.options.forEach((x) => selected.delete(`${g.id}:${x.id}`));
          if (input.checked) selected.add(key); else selected.delete(key);
          update();
        });
        return el('label', { class: 'opt' }, input, el('span', { class: 'opt-name', text: pick(o, 'name') }),
          o.price_cents ? el('span', { class: 'opt-price', text: `${o.price_cents > 0 ? '+' : ''}${money(o.price_cents)}` }) : null);
      }));
  }));

  const unitPrice = () => item.price_cents + groups.flatMap((g) => g.options.filter((o) => selected.has(`${g.id}:${o.id}`))).reduce((s, o) => s + o.price_cents, 0);
  const update = () => {
    $('#qty-val').textContent = qty;
    $('#item-add').textContent = t(line ? 'item.update' : 'item.addToOrder', { price: money(unitPrice() * qty) });
  };
  $('#qty-dec').onclick = () => { qty = Math.max(1, qty - 1); update(); };
  $('#qty-inc').onclick = () => { qty = Math.min(20, qty + 1); update(); };
  $('#item-add').onclick = () => {
    for (const g of groups) {
      const count = g.options.filter((o) => selected.has(`${g.id}:${o.id}`)).length;
      if (g.required && count === 0) return showItemError(t('item.pleaseChoose', { group: pick(g, 'name') }), g.id);
      if (g.type === 'multi' && g.max_select && count > g.max_select) return showItemError(t('item.tooMany', { n: g.max_select, group: pick(g, 'name') }), g.id);
    }
    const next = { item_id: item.id, qty, options: [...selected], instructions: $('#item-instructions').value.trim().slice(0, 140) };
    if (line) updateLine(line.key, next); else addToCart(next);
    dialog.close();
  };
  update();
  dialog.showModal();
}

function showItemError(msg, groupId) {
  const err = $('#item-error');
  err.textContent = msg;
  err.hidden = false;
  const fs = document.querySelector(`[data-group="${CSS.escape(groupId)}"]`);
  if (fs) fs.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

// ---------- cart ----------

function sanitizeCartShape(raw) {
  if (!raw || !Array.isArray(raw.lines)) return { lines: [] };
  return {
    lines: raw.lines.filter((l) => l && typeof l.item_id === 'string' && Number.isInteger(l.qty) && l.qty > 0 && l.qty <= 20)
      .slice(0, 30)
      .map((l) => ({
        key: typeof l.key === 'string' ? l.key : Math.random().toString(36).slice(2),
        item_id: l.item_id,
        qty: l.qty,
        options: Array.isArray(l.options) ? l.options.filter((o) => typeof o === 'string') : [],
        instructions: typeof l.instructions === 'string' ? l.instructions.slice(0, 140) : '',
      })),
  };
}

/** Drop cart lines whose item or options no longer exist. */
function pruneCart() {
  const before = state.cart.lines.length;
  state.cart.lines = state.cart.lines.filter((l) => {
    const item = state.items.get(l.item_id);
    if (!item) return false;
    const valid = new Set(item.modifier_groups.flatMap((gid) => (state.groups.get(gid)?.options || []).map((o) => `${gid}:${o.id}`)));
    return l.options.every((o) => valid.has(o));
  });
  if (state.cart.lines.length !== before) {
    saveCart();
    toast(t('cart.unavailable'));
  }
}

function saveCart() {
  store(CART_KEY, state.cart);
}

function sameLine(a, b) {
  return a.item_id === b.item_id && a.instructions === b.instructions
    && a.options.length === b.options.length && [...a.options].sort().join('|') === [...b.options].sort().join('|');
}

function addToCart(line) {
  const existing = state.cart.lines.find((l) => sameLine(l, line));
  if (existing) existing.qty = Math.min(20, existing.qty + line.qty);
  else state.cart.lines.push({ ...line, key: Math.random().toString(36).slice(2) });
  saveCart();
  renderCartBadge();
  toast(`${t('cart.added')}: ${pick(state.items.get(line.item_id), 'name')}`);
}

function updateLine(key, next) {
  const line = state.cart.lines.find((l) => l.key === key);
  if (line) Object.assign(line, next);
  saveCart();
  renderCartBadge();
  if ($('#cart-dialog').open) renderCart();
}

function removeLine(key) {
  state.cart.lines = state.cart.lines.filter((l) => l.key !== key);
  saveCart();
  renderCartBadge();
  renderCart();
}

function lineUnit(line) {
  const item = state.items.get(line.item_id);
  let unit = item.price_cents;
  for (const key of line.options) {
    const [gid, oid] = key.split(':');
    const opt = state.groups.get(gid)?.options.find((o) => o.id === oid);
    if (opt) unit += opt.price_cents;
  }
  return unit;
}

function totals() {
  const sum = state.cart.lines.reduce((s, l) => s + lineUnit(l) * l.qty, 0);
  const count = state.cart.lines.reduce((s, l) => s + l.qty, 0);
  const { tax_mode: mode, tax_rate_bps: bps } = state.data.settings;
  if (mode === 'added') {
    const tax = Math.round((sum * bps) / 10000);
    return { count, subtotal: sum, tax, total: sum + tax, included: false };
  }
  const tax = sum - Math.round((sum * 10000) / (10000 + bps));
  return { count, subtotal: sum, tax, total: sum, included: true };
}

function renderCartBadge() {
  if (!state.data) return;
  const { count, total } = totals();
  const badge = $('#cart-count');
  badge.textContent = count;
  badge.hidden = count === 0;
  $('#mobile-cart').hidden = count === 0;
  $('#mobile-cart-count').textContent = count;
  $('#mobile-cart-total').textContent = money(total);
}

function openCart() {
  if (!state.data) return;
  renderCart();
  $('#cart-dialog').showModal();
}

function optionNames(line) {
  return line.options.map((key) => {
    const [gid, oid] = key.split(':');
    const o = state.groups.get(gid)?.options.find((x) => x.id === oid);
    return o ? pick(o, 'name') : '';
  }).filter(Boolean).join(', ');
}

function renderCart() {
  const body = $('#cart-body');
  if (!state.cart.lines.length) {
    body.replaceChildren(el('div', { class: 'cart-empty' },
      el('p', { text: t('cart.empty') }),
      el('button', { type: 'button', class: 'btn btn-primary', onclick: () => { $('#cart-dialog').close(); location.hash = '#order'; } }, t('cart.browse'))));
    return;
  }
  const loc = currentLocation();
  const lines = el('ul', { class: 'cart-lines' }, state.cart.lines.map((l) => {
    const item = state.items.get(l.item_id);
    const soldOut = isSoldOut(item);
    const opts = optionNames(l);
    return el('li', { class: `cart-line${soldOut ? ' is-soldout' : ''}` },
      el('div', { class: 'cart-line-main' },
        el('span', { class: 'cart-qty', text: `${l.qty}×` }),
        el('div', {},
          el('div', { class: 'cart-name', text: pick(item, 'name') }),
          opts ? el('div', { class: 'cart-opts', text: opts }) : null,
          l.instructions ? el('div', { class: 'cart-opts', text: `“${l.instructions}”` }) : null,
          soldOut ? el('div', { class: 'cart-warn', text: t('cart.soldOutHere', { location: loc.name }) }) : null),
        el('span', { class: 'cart-price', text: money(lineUnit(l) * l.qty) })),
      el('div', { class: 'cart-line-actions' },
        el('button', { type: 'button', class: 'link-btn', onclick: () => { $('#cart-dialog').close(); openItem(item, l); } }, t('cart.edit')),
        el('button', { type: 'button', class: 'link-btn', onclick: () => removeLine(l.key) }, t('cart.remove'))));
  }));

  const tt = totals();
  const summary = el('dl', { class: 'cart-summary' },
    tt.included ? null : el('div', {}, el('dt', { text: t('cart.subtotal') }), el('dd', { text: money(tt.subtotal) })),
    tt.included ? null : el('div', {}, el('dt', { text: t('cart.tax') }), el('dd', { text: money(tt.tax) })),
    el('div', { class: 'cart-total' }, el('dt', { text: t('cart.total') }), el('dd', { text: money(tt.total) })),
    tt.included ? el('p', { class: 'fine', text: t('cart.taxIncluded', { amount: money(tt.tax) }) }) : null);

  body.replaceChildren(lines, summary, checkoutForm(tt));
  if (state.checkout.slotsFor !== state.locationId) refreshSlots();
}

// ---------- checkout ----------

async function refreshSlots() {
  const id = state.locationId;
  try {
    const fresh = await api(`/api/pickup?location=${encodeURIComponent(id)}`);
    const idx = state.data.locations.findIndex((l) => l.id === id);
    if (idx > -1) state.data.locations[idx] = fresh;
    state.checkout.slotsFor = id;
    if ($('#cart-dialog').open && state.locationId === id) renderCart();
  } catch { /* use the slots we already have */ }
}

function checkoutForm(tt) {
  const s = state.data.settings;
  const loc = currentLocation();
  const anySoldOut = state.cart.lines.some((l) => isSoldOut(state.items.get(l.item_id)));
  const form = el('form', { class: 'checkout', novalidate: true });
  form.append(el('h3', { text: t('checkout.title') }));

  // Location
  form.append(el('fieldset', { class: 'field' },
    el('legend', { text: t('checkout.location') }),
    el('div', { class: 'seg' }, state.data.locations.map((l) => {
      const input = el('input', { type: 'radio', name: 'co-loc', value: l.id, checked: l.id === state.locationId });
      input.addEventListener('change', () => selectLocation(l.id));
      return el('label', {}, input, el('span', { text: l.name }));
    }))));

  const blocked = !s.ordering_enabled ? t('order.off')
    : loc.ordering_paused ? t('order.paused', { phone: loc.phone || '' }) : '';
  if (blocked) {
    form.append(el('p', { class: 'form-error', text: blocked }));
    return form;
  }

  // Pickup time
  const options = [];
  if (loc.pickup.asap) options.push({ value: 'asap', label: t('checkout.asap', { time: time12(loc.pickup.asap) }) });
  for (const slot of loc.pickup.slots) options.push({ value: slot, label: t('checkout.at', { time: time12(slot) }) });
  if (!options.length) {
    form.append(el('p', { class: 'form-error', text: `${t('checkout.noTimes')} ${openText(loc).text}` }));
    return form;
  }
  if (!options.some((o) => o.value === state.checkout.pickup)) state.checkout.pickup = options[0].value;
  const select = el('select', { id: 'co-time', required: true }, options.map((o) => el('option', { value: o.value, selected: o.value === state.checkout.pickup, text: o.label })));
  select.addEventListener('change', () => { state.checkout.pickup = select.value; });
  form.append(el('label', { class: 'field' }, el('span', { text: t('checkout.when') }), select));

  // Contact
  const saved = store('yy_contact') || {};
  form.append(
    el('label', { class: 'field' }, el('span', { text: t('checkout.name') }),
      el('input', { id: 'co-name', name: 'name', autocomplete: 'name', maxlength: 60, required: true, value: saved.name || '' })),
    el('label', { class: 'field' }, el('span', { text: t('checkout.phone') }),
      el('input', { id: 'co-phone', name: 'tel', type: 'tel', inputmode: 'tel', autocomplete: 'tel', maxlength: 20, required: true, value: saved.phone || '' }),
      el('small', { text: t('checkout.phoneHelp') })),
    el('label', { class: 'field' }, el('span', { text: t('checkout.email') }),
      el('input', { id: 'co-email', name: 'email', type: 'email', autocomplete: 'email', maxlength: 254, value: saved.email || '' })),
    el('label', { class: 'field' }, el('span', { text: t('checkout.notes') }),
      el('textarea', { id: 'co-notes', rows: 2, maxlength: 300 })),
    // Honeypot: hidden from people, bots fill it in.
    el('div', { class: 'hp', 'aria-hidden': 'true' },
      el('label', {}, 'Website', el('input', { id: 'co-website', name: 'website', tabindex: '-1', autocomplete: 'off' }))),
  );

  // Payment
  const methods = [];
  if (s.allow_pay_at_pickup) methods.push({ value: 'pickup', label: t('checkout.payPickup'), help: t('checkout.payPickupHelp') });
  if (s.card_enabled) methods.push({ value: 'card', label: t('checkout.payCard'), help: t('checkout.payCardHelp') });
  if (!methods.some((m) => m.value === state.checkout.payment)) state.checkout.payment = (methods[0] || {}).value || '';
  const submit = el('button', { type: 'submit', class: 'btn btn-primary btn-lg btn-block', disabled: anySoldOut || !methods.length });
  const setSubmitLabel = () => {
    submit.textContent = state.checkout.submitting ? t('checkout.placing')
      : t(state.checkout.payment === 'card' ? 'checkout.continuePay' : 'checkout.place', { price: money(tt.total) });
  };
  form.append(el('fieldset', { class: 'field' },
    el('legend', { text: t('checkout.pay') }),
    methods.map((m) => {
      const input = el('input', { type: 'radio', name: 'co-pay', value: m.value, checked: m.value === state.checkout.payment });
      input.addEventListener('change', () => { state.checkout.payment = m.value; setSubmitLabel(); });
      return el('label', { class: 'pay-opt' }, input, el('span', {}, el('strong', { text: m.label }), el('small', { text: m.help })));
    })));

  let turnstileBox = null;
  if (s.turnstile_site_key) {
    turnstileBox = el('div', { class: 'cf-turnstile', 'data-sitekey': s.turnstile_site_key, 'data-language': lang() });
    form.append(turnstileBox);
    loadTurnstile();
  }

  const error = el('p', { class: 'form-error', role: 'alert', hidden: !state.checkout.error, text: state.checkout.error });
  setSubmitLabel();
  form.append(error, submit, el('p', { class: 'fine', text: t('checkout.agree') }));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.checkout.submitting) return;
    const name = $('#co-name').value.trim();
    const phone = $('#co-phone').value.trim();
    const email = $('#co-email').value.trim();
    if (!name) return fail(t('checkout.name'), $('#co-name'));
    if (phone.replace(/\D/g, '').length < 10) return fail(t('checkout.phone'), $('#co-phone'));
    store('yy_contact', { name, phone, email });

    state.checkout.submitting = true;
    state.checkout.error = '';
    error.hidden = true;
    submit.disabled = true;
    setSubmitLabel();
    try {
      const tsInput = form.querySelector('[name="cf-turnstile-response"]');
      const res = await api('/api/orders', {
        method: 'POST',
        body: {
          location_id: state.locationId,
          pickup: state.checkout.pickup,
          customer: { name, phone, email },
          notes: $('#co-notes').value,
          items: state.cart.lines.map(({ item_id, qty, options, instructions }) => ({ item_id, qty, options, instructions })),
          payment: state.checkout.payment,
          lang: lang(),
          website: $('#co-website').value,
          turnstile_token: tsInput ? tsInput.value : undefined,
        },
      });
      state.cart = { lines: [] };
      saveCart();
      store('yy_last_order', { token: res.token, at: Date.now() });
      if (res.checkout_url && /^https:\/\//.test(res.checkout_url)) {
        location.href = res.checkout_url;
      } else {
        location.href = `/order.html?t=${encodeURIComponent(res.token)}`;
      }
    } catch (err) {
      state.checkout.submitting = false;
      state.checkout.error = err.code === 'network' ? t('checkout.network') : (err.message || t('checkout.error'));
      if (['pickup_unavailable', 'location_paused', 'ordering_closed', 'invalid_cart'].includes(err.code)) {
        try { await loadMenu(); state.checkout.slotsFor = ''; renderAll(); } catch { /* ignore */ }
      }
      renderCart();
      if (window.turnstile && turnstileBox) try { window.turnstile.reset(); } catch { /* ignore */ }
    }
  });

  function fail(label, input) {
    error.textContent = t('checkout.required', { field: label });
    error.hidden = false;
    input.focus();
  }

  return form;
}

let turnstileLoading = false;
function loadTurnstile() {
  if (turnstileLoading) {
    if (window.turnstile) try { window.turnstile.render('.cf-turnstile'); } catch { /* already rendered */ }
    return;
  }
  turnstileLoading = true;
  document.head.append(el('script', { src: 'https://challenges.cloudflare.com/turnstile/v0/api.js', async: true, defer: true }));
}

// ---------- locations ----------

function renderLocations() {
  const grid = $('#loc-grid');
  const footer = $('#footer-locs');
  grid.replaceChildren(...state.data.locations.map((l) => {
    const s = openText(l);
    const todayDow = DOW[new Date(`${l.pickup.date}T12:00:00Z`).getUTCDay()];
    const address = [l.address, [l.city, l.region].filter(Boolean).join(', '), l.postal_code].filter(Boolean).join(' ');
    return el('article', { class: 'loc-card' },
      el('div', { class: 'loc-card-head' },
        el('h3', { text: l.name }),
        el('span', { class: `chip ${s.open ? 'chip-open' : 'chip-closed'}` }, el('span', { class: 'dot', 'aria-hidden': 'true' }), s.text)),
      el('p', { class: 'loc-address', text: address }),
      el('div', { class: 'loc-actions' },
        l.maps_url ? el('a', { class: 'btn btn-ghost', href: l.maps_url, target: '_blank', rel: 'noopener' }, t('loc.directions')) : null,
        l.phone ? el('a', { class: 'btn btn-ghost', href: `tel:${l.phone.replace(/[^\d+]/g, '')}` }, `${t('loc.call')} ${l.phone}`) : null),
      el('table', { class: 'hours' },
        el('caption', { text: t('loc.hours') }),
        el('tbody', {}, DAY_ORDER.map((d) => {
          const list = (l.hours && l.hours[d]) || [];
          return el('tr', { class: d === todayDow ? 'today' : '' },
            el('th', { scope: 'row', text: t(`day.${d}`) }),
            el('td', { text: list.length ? list.map(([o, c]) => `${time12(o)} – ${time12(c)}`).join(', ') : t('loc.closed') }));
        }))));
  }));
  footer.replaceChildren(...state.data.locations.map((l) => el('p', {},
    el('strong', { text: l.name }), el('br'), l.address, l.phone ? el('br') : null,
    l.phone ? el('a', { href: `tel:${l.phone.replace(/[^\d+]/g, '')}`, text: l.phone }) : null)));
}
