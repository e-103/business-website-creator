// Kitchen dashboard + owner admin panel.
import { el, $, money, time12, api } from './util.js';

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const DAY_LABEL = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
const NEXT = { new: ['preparing', 'Start preparing', 'info'], preparing: ['ready', 'Mark ready', 'ok'], ready: ['completed', 'Picked up', 'primary'] };
const PREV = { preparing: 'new', ready: 'preparing', completed: 'ready' };
const STATUS_LABEL = { awaiting_payment: 'Awaiting card payment', new: 'New', preparing: 'Preparing', ready: 'Ready', completed: 'Picked up', cancelled: 'Cancelled' };

const state = {
  role: null,
  tab: 'orders',
  view: 'active',
  orders: [],
  seen: new Set(),
  firstLoad: true,
  locations: [],
  pollTimer: null,
  sound: false,
  audio: null,
  wakeLock: null,
  menu: null,
};

document.addEventListener('DOMContentLoaded', init);

// ---------- helpers ----------

function toast(msg, bad = false) {
  const n = $('#toast');
  n.textContent = msg;
  n.className = `toast${bad ? ' bad' : ''}`;
  n.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { n.hidden = true; }, bad ? 5000 : 2500);
}

async function call(path, opts) {
  try {
    return await api(path, opts);
  } catch (err) {
    if (err.status === 401) { showLogin(); throw err; }
    toast(err.code === 'network' ? 'No internet connection. Retrying…' : err.message, true);
    throw err;
  }
}

const isOwner = () => state.role === 'owner';

function openModal(...children) {
  $('#modal-inner').replaceChildren(...children);
  $('#modal').showModal();
}
function closeModal() { $('#modal').close(); }

function field(label, input, help) {
  return el('label', { class: 'field' }, el('span', { text: label }), input, help ? el('small', { text: help }) : null);
}
function check(label, input) {
  return el('label', { class: 'check' }, input, label);
}
const dollars = (cents) => (cents / 100).toFixed(2);
function toCents(str) {
  const n = Number(String(str).replace(/[$,\s]/g, ''));
  if (!Number.isFinite(n)) return NaN;
  return Math.round(n * 100);
}
function slugify(s) {
  return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
}

// ---------- auth ----------

async function init() {
  $('#login-form').addEventListener('submit', login);
  $('#logout').addEventListener('click', logout);
  $('#tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab]');
    if (b) switchTab(b.dataset.tab);
  });
  $('#order-view').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-view]');
    if (!b) return;
    state.view = b.dataset.view;
    $('#order-view').querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
    loadOrders();
  });
  $('#order-loc').addEventListener('change', renderOrders);
  $('#sound-btn').addEventListener('click', toggleSound);
  $('#modal').addEventListener('click', (e) => { if (e.target === $('#modal')) closeModal(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.role) { loadOrders(); requestWakeLock(); }
  });

  try {
    const s = await api('/api/admin/session');
    if (s.role) start(s.role);
    else showLogin(s.needs_setup);
  } catch {
    showLogin();
  }
}

function showLogin(needsSetup = false) {
  clearInterval(state.pollTimer);
  state.role = null;
  $('#app-view').hidden = true;
  $('#login-view').hidden = false;
  $('#setup-msg').hidden = !needsSetup;
  $('#login-password').focus();
}

async function login(e) {
  e.preventDefault();
  const err = $('#login-error');
  err.hidden = true;
  try {
    const res = await api('/api/admin/login', { method: 'POST', body: { password: $('#login-password').value } });
    $('#login-password').value = '';
    start(res.role);
  } catch (ex) {
    err.textContent = ex.message || 'Sign in failed';
    err.hidden = false;
  }
}

async function logout() {
  try { await api('/api/admin/logout', { method: 'POST', body: {} }); } catch { /* ignore */ }
  showLogin();
}

async function start(role) {
  state.role = role;
  $('#login-view').hidden = true;
  $('#app-view').hidden = false;
  $('#role-label').textContent = role === 'owner' ? 'Owner' : 'Staff';
  document.querySelectorAll('[data-owner]').forEach((n) => { n.hidden = !isOwner(); });
  await loadLocations();
  switchTab('orders');
  clearInterval(state.pollTimer);
  state.pollTimer = setInterval(() => { if (document.visibilityState === 'visible') loadOrders(true); }, 8000);
}

function switchTab(tab) {
  state.tab = tab;
  $('#tabs').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  for (const t of ['orders', 'menu', 'locations', 'settings', 'security']) $(`#tab-${t}`).hidden = t !== tab;
  if (tab === 'orders') loadOrders();
  if (tab === 'menu') loadMenu();
  if (tab === 'locations') renderLocationsTab();
  if (tab === 'settings') renderSettingsTab();
  if (tab === 'security') renderSecurityTab();
}

// ---------- locations / pause ----------

async function loadLocations() {
  const { locations } = await call('/api/admin/locations');
  state.locations = locations;
  const sel = $('#order-loc');
  const current = sel.value;
  sel.replaceChildren(el('option', { value: '', text: 'All' }), ...locations.map((l) => el('option', { value: l.id, text: l.name, selected: l.id === current })));
  renderPauseControls();
}

function renderPauseControls() {
  $('#pause-controls').replaceChildren(...state.locations.map((l) => el('button', {
    type: 'button',
    class: `btn small ${l.ordering_paused ? 'primary' : 'ghost'}`,
    title: l.ordering_paused ? 'Online orders are paused. Tap to resume.' : 'Tap to stop new online orders (e.g. when slammed).',
    onclick: async () => {
      const paused = !l.ordering_paused;
      if (paused && !confirm(`Pause online orders for ${l.name}? Customers will be asked to call instead.`)) return;
      await call(`/api/admin/locations/${encodeURIComponent(l.id)}/pause`, { method: 'POST', body: { paused } });
      l.ordering_paused = paused;
      renderPauseControls();
      toast(paused ? `${l.name}: online orders paused` : `${l.name}: online orders resumed`);
    },
  }, l.ordering_paused ? `▶ Resume ${l.name}` : `⏸ Pause ${l.name}`)));
}

// ---------- order alerts ----------

function toggleSound() {
  if (!state.audio) {
    try { state.audio = new (window.AudioContext || window.webkitAudioContext)(); } catch { toast('This browser cannot play sounds', true); return; }
  }
  state.audio.resume();
  state.sound = !state.sound;
  const btn = $('#sound-btn');
  btn.textContent = state.sound ? '🔔 Alerts ON' : '🔔 Turn on order alerts';
  btn.className = `btn ${state.sound ? 'ok' : 'warn'}`;
  if (state.sound) { chime(); requestWakeLock(); }
}

function chime() {
  if (!state.sound || !state.audio) return;
  const ctx = state.audio;
  const now = ctx.currentTime;
  [0, 0.22, 0.44].forEach((offset, i) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = [880, 1175, 1568][i];
    gain.gain.setValueAtTime(0.0001, now + offset);
    gain.gain.exponentialRampToValueAtTime(0.5, now + offset + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.35);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now + offset);
    osc.stop(now + offset + 0.4);
  });
}

async function requestWakeLock() {
  // Keep the kitchen tablet's screen on while alerts are enabled.
  if (!state.sound || !('wakeLock' in navigator)) return;
  try { state.wakeLock = await navigator.wakeLock.request('screen'); } catch { /* not allowed */ }
}

// ---------- orders ----------

async function loadOrders(quiet = false) {
  if (!state.role) return;
  let data;
  try {
    data = await (quiet ? api : call)(`/api/admin/orders?view=${state.view}`);
  } catch (err) {
    if (err.status === 401) showLogin();
    $('#last-sync').textContent = 'Connection problem. Retrying…';
    return;
  }
  const fresh = [];
  for (const o of data.orders) {
    if (o.status === 'new' && !state.seen.has(o.num) && !state.firstLoad) fresh.push(o.num);
    state.seen.add(o.num);
  }
  state.firstLoad = false;
  state.orders = data.orders;
  state.freshNums = new Set(fresh);
  if (fresh.length) {
    chime();
    toast(`New order${fresh.length > 1 ? 's' : ''}: #${fresh.join(', #')}`);
  }
  $('#last-sync').textContent = `Updated ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })}`;
  renderOrders();
}

function locName(id) {
  return (state.locations.find((l) => l.id === id) || {}).name || id;
}

function renderOrders() {
  const locFilter = $('#order-loc').value;
  const orders = state.orders.filter((o) => !locFilter || o.location_id === locFilter);
  const newCount = state.orders.filter((o) => o.status === 'new').length;
  $('#new-count').textContent = newCount;
  $('#new-count').hidden = newCount === 0;
  document.title = newCount ? `(${newCount}) New orders | YUM-YUM` : 'Kitchen & Admin | YUM-YUM';

  const root = $('#orders-root');
  if (state.view === 'recent') {
    root.replaceChildren(recentTable(orders));
    return;
  }
  const byPickup = (a, b) => (a.pickup_date + a.pickup_time).localeCompare(b.pickup_date + b.pickup_time);
  const cols = [['new', 'New'], ['preparing', 'Preparing'], ['ready', 'Ready for pickup']];
  root.replaceChildren(el('div', { class: 'board' }, cols.map(([status, label]) => {
    const list = orders.filter((o) => o.status === status).sort(byPickup);
    return el('section', { class: 'col' },
      el('h2', {}, label, el('span', { class: 'col-count', text: list.length })),
      el('div', { class: 'col-list' }, list.length ? list.map(ticket) : el('div', { class: 'empty', text: 'Nothing here' })));
  })));
}

function ticket(o) {
  const now = new Date();
  const todayLocal = now.toLocaleDateString('en-CA');
  const nowHHMM = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const late = o.status !== 'ready' && (o.pickup_date < todayLocal || (o.pickup_date === todayLocal && o.pickup_time < nowHHMM));
  const placed = new Date(o.created_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  const [nextStatus, nextLabel, nextClass] = NEXT[o.status] || [];
  return el('article', { class: `ticket ${o.status}${state.freshNums && state.freshNums.has(o.num) ? ' fresh' : ''}` },
    el('div', { class: 'ticket-head' },
      el('span', { class: 'ticket-num', text: `#${o.num}` }),
      el('span', { class: `ticket-time${late ? ' late' : ''}`, text: `${o.pickup_asap ? 'ASAP ' : ''}${time12(o.pickup_time)}${o.pickup_date !== todayLocal ? ` (${o.pickup_date})` : ''}` })),
    el('div', { class: 'ticket-meta' },
      el('strong', { text: o.customer_name }),
      el('a', { href: `tel:${o.customer_phone.replace(/\D/g, '')}`, text: o.customer_phone }),
      el('span', { text: locName(o.location_id) }),
      el('span', { text: `placed ${placed}` }),
      el('span', { class: `tag ${o.payment_status === 'paid' ? 'paid' : 'unpaid'}`, text: o.payment_status === 'paid' ? (o.payment_method === 'card' ? 'Paid online' : 'Paid') : `Collect ${money(o.total_cents)}` })),
    o.notes ? el('div', { class: 'note', text: `Note: ${o.notes}` }) : null,
    el('ul', {}, o.lines.map((l) => el('li', {},
      el('strong', { text: `${l.qty}× ${l.name_en}` }),
      l.options.length ? el('div', { class: 'opts', text: l.options.map((x) => x.name_en).join(', ') }) : null,
      l.instructions ? el('div', { class: 'instr', text: `“${l.instructions}”` }) : null))),
    el('div', { class: 'ticket-total', text: `Total ${money(o.total_cents)}` }),
    el('div', { class: 'ticket-actions' },
      nextStatus ? el('button', { type: 'button', class: `btn ${nextClass}`, onclick: () => setStatus(o, nextStatus) }, nextLabel) : null,
      PREV[o.status] ? el('button', { type: 'button', class: 'btn ghost small', title: 'Undo / move back', onclick: () => setStatus(o, PREV[o.status]) }, '↩') : null,
      o.payment_method === 'pickup' ? el('button', { type: 'button', class: 'btn ghost small', onclick: () => setPaid(o, o.payment_status !== 'paid') }, o.payment_status === 'paid' ? 'Mark unpaid' : 'Mark paid') : null,
      el('button', { type: 'button', class: 'btn danger small', onclick: () => { if (confirm(`Cancel order #${o.num}? ${o.payment_method === 'card' ? 'Remember to refund it in your payment dashboard.' : ''}`)) setStatus(o, 'cancelled'); } }, 'Cancel')));
}

async function setStatus(o, status) {
  await call(`/api/admin/orders/${o.num}/status`, { method: 'POST', body: { status } });
  o.status = status;
  if (state.view === 'active' && !['new', 'preparing', 'ready'].includes(status)) state.orders = state.orders.filter((x) => x.num !== o.num);
  renderOrders();
  if (status === 'cancelled' || status === 'completed') {
    toast(`#${o.num} ${STATUS_LABEL[status].toLowerCase()}`);
  }
}

async function setPaid(o, paid) {
  await call(`/api/admin/orders/${o.num}/paid`, { method: 'POST', body: { paid } });
  o.payment_status = paid ? 'paid' : 'unpaid';
  renderOrders();
}

function recentTable(orders) {
  if (!orders.length) return el('div', { class: 'empty', text: 'No orders in the last 3 days' });
  const total = orders.filter((o) => o.status !== 'cancelled' && o.status !== 'awaiting_payment').reduce((s, o) => s + o.total_cents, 0);
  return el('div', {},
    el('p', { class: 'muted', text: `${orders.length} orders · ${money(total)} in non-cancelled orders` }),
    el('div', { class: 'table-wrap' }, el('table', { class: 'list' },
      el('thead', {}, el('tr', {}, ['#', 'Placed', 'Pickup', 'Customer', 'Location', 'Items', 'Total', 'Payment', 'Status', ''].map((h) => el('th', { text: h })))),
      el('tbody', {}, orders.map((o) => el('tr', {},
        el('td', { text: o.num }),
        el('td', { text: new Date(o.created_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) }),
        el('td', { text: `${o.pickup_date} ${time12(o.pickup_time)}` }),
        el('td', {}, o.customer_name, el('br'), el('a', { href: `tel:${o.customer_phone.replace(/\D/g, '')}`, text: o.customer_phone })),
        el('td', { text: locName(o.location_id) }),
        el('td', { text: o.lines.map((l) => `${l.qty}× ${l.name_en}`).join(', ') }),
        el('td', { text: money(o.total_cents) }),
        el('td', { text: `${o.payment_method === 'card' ? 'Card' : 'At pickup'} · ${o.payment_status}` }),
        el('td', { text: STATUS_LABEL[o.status] || o.status }),
        el('td', {}, ['new', 'preparing', 'ready', 'completed', 'cancelled'].includes(o.status) && o.status !== 'cancelled'
          ? el('button', { type: 'button', class: 'btn ghost small', onclick: () => setStatus(o, o.status === 'completed' ? 'ready' : 'cancelled') }, o.status === 'completed' ? 'Reopen' : 'Cancel')
          : null)))))));
}

// ---------- menu ----------

async function loadMenu() {
  state.menu = await call('/api/admin/menu');
  const sel = $('#menu-loc');
  const prev = sel.value;
  sel.replaceChildren(...state.menu.locations.map((l) => el('option', { value: l.id, text: l.name, selected: l.id === prev })));
  sel.onchange = renderMenu;
  $('#menu-search').oninput = renderMenu;
  $('#add-item').onclick = () => editItem(null);
  $('#add-category').onclick = () => editCategory(null);
  $('#manage-groups').onclick = manageGroups;
  renderMenu();
}

function renderMenu() {
  const { categories, items } = state.menu;
  const locId = $('#menu-loc').value;
  const q = $('#menu-search').value.trim().toLowerCase();
  const root = $('#menu-admin-root');
  root.replaceChildren(...categories.map((c) => {
    const list = items.filter((i) => i.category_id === c.id && (!q || `${i.name_en} ${i.name_es}`.toLowerCase().includes(q)));
    if (q && !list.length) return '';
    return el('section', { class: 'cat-block' },
      el('div', { class: 'cat-head' },
        el('h2', {}, c.name_en, c.active ? null : el('span', { class: 'flag hidden-flag', text: 'Hidden' })),
        isOwner() ? el('button', { type: 'button', class: 'btn ghost small', onclick: () => editCategory(c) }, 'Edit') : null),
      list.map((i) => itemRow(i, locId)));
  }));
}

function itemRow(item, locId) {
  const soldOut = item.sold_out_at.includes(locId);
  const box = el('input', { type: 'checkbox', checked: soldOut });
  box.addEventListener('change', async () => {
    try {
      const res = await call(`/api/admin/items/${encodeURIComponent(item.id)}/sold-out`, { method: 'POST', body: { location_id: locId, sold_out: box.checked } });
      item.sold_out_at = res.sold_out_at;
      toast(`${item.name_en}: ${box.checked ? 'SOLD OUT' : 'available'} at ${locName(locId)}`);
    } catch { box.checked = !box.checked; }
  });
  return el('div', { class: 'item-row' },
    el('div', { class: 'name' }, item.name_en,
      item.active ? null : el('span', { class: 'flag hidden-flag', text: 'Hidden' }),
      item.placeholder ? el('span', { class: 'flag confirm', text: 'Confirm' }) : null,
      item.name_es && item.name_es !== item.name_en ? el('small', { text: item.name_es }) : null),
    el('span', { class: 'price', text: money(item.price_cents) }),
    el('label', { class: 'switch' }, box, 'Sold out'),
    isOwner() ? el('button', { type: 'button', class: 'btn ghost small', onclick: () => editItem(item) }, 'Edit') : null);
}

function editItem(item) {
  const isNew = !item;
  const m = state.menu;
  item = item || { id: '', category_id: m.categories[0]?.id || '', name_en: '', name_es: '', desc_en: '', desc_es: '', price_cents: 0, image: '', modifier_groups: [], active: true, featured: false, placeholder: false, sort: 999 };
  const f = {
    name_en: el('input', { value: item.name_en, maxlength: 80, required: true }),
    name_es: el('input', { value: item.name_es, maxlength: 80 }),
    desc_en: el('textarea', { rows: 2, maxlength: 300, text: item.desc_en }),
    desc_es: el('textarea', { rows: 2, maxlength: 300, text: item.desc_es }),
    price: el('input', { value: dollars(item.price_cents), inputmode: 'decimal' }),
    category: el('select', {}, m.categories.map((c) => el('option', { value: c.id, text: c.name_en, selected: c.id === item.category_id }))),
    image: el('input', { value: item.image, placeholder: '/images/photo.webp or https://…' }),
    sort: el('input', { type: 'number', value: item.sort, min: 0, max: 10000 }),
    active: el('input', { type: 'checkbox', checked: item.active }),
    featured: el('input', { type: 'checkbox', checked: item.featured }),
    placeholder: el('input', { type: 'checkbox', checked: item.placeholder }),
  };
  const groupBoxes = m.modifier_groups.map((g) => ({ g, box: el('input', { type: 'checkbox', checked: item.modifier_groups.includes(g.id) }) }));
  const err = el('p', { class: 'error', hidden: true });

  const save = async () => {
    const price = toCents(f.price.value);
    if (!f.name_en.value.trim()) { err.textContent = 'Name is required'; err.hidden = false; return; }
    if (!Number.isInteger(price) || price < 0) { err.textContent = 'Enter a price like 9.50'; err.hidden = false; return; }
    const id = isNew ? slugify(f.name_en.value) || `item-${Date.now()}` : item.id;
    if (isNew && m.items.some((i) => i.id === id)) { err.textContent = 'An item with this name already exists'; err.hidden = false; return; }
    try {
      await call(`/api/admin/items/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: {
          category_id: f.category.value, name_en: f.name_en.value, name_es: f.name_es.value,
          desc_en: f.desc_en.value, desc_es: f.desc_es.value, price_cents: price, image: f.image.value,
          modifier_groups: groupBoxes.filter((x) => x.box.checked).map((x) => x.g.id),
          active: f.active.checked, featured: f.featured.checked, placeholder: f.placeholder.checked,
          sort: Number(f.sort.value) || 0,
        },
      });
      closeModal();
      toast('Saved. Live on the website now.');
      loadMenu();
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
  };

  const del = async () => {
    if (!confirm(`Delete "${item.name_en}" permanently? (Tip: uncheck "Show on website" to hide it temporarily instead.)`)) return;
    await call(`/api/admin/items/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
    closeModal();
    toast('Item deleted');
    loadMenu();
  };

  openModal(
    el('h2', { text: isNew ? 'Add menu item' : `Edit: ${item.name_en}` }),
    el('div', { class: 'grid2' },
      field('Name (English)', f.name_en), field('Name (Español)', f.name_es),
      field('Description (English)', f.desc_en), field('Descripción (Español)', f.desc_es),
      field('Price ($)', f.price), field('Category', f.category),
      field('Photo', f.image, 'Optional. A /images/... file or an https:// image link.'), field('Sort order', f.sort, 'Lower numbers show first.')),
    el('fieldset', { class: 'field' }, el('span', { text: 'Option groups (choices customers make)' }),
      groupBoxes.length ? groupBoxes.map(({ g, box }) => check(`${g.name_en}${g.required ? ' (required)' : ''}`, box)) : el('small', { text: 'No option groups yet.' })),
    check('Show on website', f.active),
    check('Feature in “Fan favorites”', f.featured),
    check('Needs confirmation (shows a yellow flag here only)', f.placeholder),
    err,
    el('div', { class: 'actions' },
      el('button', { type: 'button', class: 'btn primary', onclick: save }, 'Save'),
      el('button', { type: 'button', class: 'btn ghost', onclick: closeModal }, 'Cancel'),
      el('span', { class: 'spacer' }),
      isNew ? null : el('button', { type: 'button', class: 'btn danger', onclick: del }, 'Delete')));
}

function editCategory(cat) {
  const isNew = !cat;
  cat = cat || { id: '', name_en: '', name_es: '', note_en: '', note_es: '', sort: state.menu.categories.length, active: true };
  const f = {
    name_en: el('input', { value: cat.name_en, maxlength: 60 }),
    name_es: el('input', { value: cat.name_es, maxlength: 60 }),
    note_en: el('input', { value: cat.note_en, maxlength: 120 }),
    note_es: el('input', { value: cat.note_es, maxlength: 120 }),
    sort: el('input', { type: 'number', value: cat.sort, min: 0 }),
    active: el('input', { type: 'checkbox', checked: cat.active }),
  };
  const err = el('p', { class: 'error', hidden: true });
  const save = async () => {
    const id = isNew ? slugify(f.name_en.value) : cat.id;
    if (!id) { err.textContent = 'Name is required'; err.hidden = false; return; }
    try {
      await call(`/api/admin/categories/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: { name_en: f.name_en.value, name_es: f.name_es.value, note_en: f.note_en.value, note_es: f.note_es.value, sort: Number(f.sort.value) || 0, active: f.active.checked },
      });
      closeModal(); toast('Category saved'); loadMenu();
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
  };
  const del = async () => {
    if (!confirm(`Delete category "${cat.name_en}"?`)) return;
    try { await call(`/api/admin/categories/${encodeURIComponent(cat.id)}`, { method: 'DELETE' }); closeModal(); loadMenu(); } catch { /* toast shown */ }
  };
  openModal(
    el('h2', { text: isNew ? 'Add category' : `Edit category: ${cat.name_en}` }),
    el('div', { class: 'grid2' },
      field('Name (English)', f.name_en), field('Nombre (Español)', f.name_es),
      field('Note (English)', f.note_en, 'Small line under the title. Optional.'), field('Nota (Español)', f.note_es),
      field('Sort order', f.sort)),
    check('Show on website', f.active), err,
    el('div', { class: 'actions' },
      el('button', { type: 'button', class: 'btn primary', onclick: save }, 'Save'),
      el('button', { type: 'button', class: 'btn ghost', onclick: closeModal }, 'Cancel'),
      el('span', { class: 'spacer' }),
      isNew ? null : el('button', { type: 'button', class: 'btn danger', onclick: del }, 'Delete')));
}

function manageGroups() {
  openModal(
    el('h2', { text: 'Option groups' }),
    el('p', { class: 'muted', text: 'Choices customers make on an item, like meat type, extras, or “no onion”. Attach groups to items in each item’s Edit screen.' }),
    el('div', { class: 'opt-rows' }, state.menu.modifier_groups.map((g) => el('div', { class: 'item-row' },
      el('div', { class: 'name' }, g.name_en, g.placeholder ? el('span', { class: 'flag confirm', text: 'Confirm' }) : null,
        el('small', { text: g.options.map((o) => `${o.name_en}${o.price_cents ? ` (${o.price_cents > 0 ? '+' : ''}${money(o.price_cents)})` : ''}`).join(', ') })),
      el('button', { type: 'button', class: 'btn ghost small', onclick: () => editGroup(g) }, 'Edit')))),
    el('div', { class: 'actions' },
      el('button', { type: 'button', class: 'btn primary', onclick: () => editGroup(null) }, '+ New option group'),
      el('button', { type: 'button', class: 'btn ghost', onclick: closeModal }, 'Close')));
}

function editGroup(group) {
  const isNew = !group;
  group = group || { id: '', name_en: '', name_es: '', type: 'multi', required: false, max_select: 0, options: [], placeholder: false };
  const f = {
    name_en: el('input', { value: group.name_en, maxlength: 60 }),
    name_es: el('input', { value: group.name_es, maxlength: 60 }),
    type: el('select', {}, el('option', { value: 'single', text: 'Pick exactly one (e.g. meat)', selected: group.type === 'single' }), el('option', { value: 'multi', text: 'Pick any (e.g. extras)', selected: group.type === 'multi' })),
    required: el('input', { type: 'checkbox', checked: group.required }),
    max: el('input', { type: 'number', min: 0, max: 40, value: group.max_select }),
    placeholder: el('input', { type: 'checkbox', checked: group.placeholder }),
  };
  const rows = el('div', { class: 'opt-rows' });
  const addRow = (o = { id: '', name_en: '', name_es: '', price_cents: 0 }) => {
    const row = el('div', { class: 'opt-row' },
      el('input', { value: o.name_en, placeholder: 'Option (English)', 'aria-label': 'Option English', dataset: { k: 'name_en' } }),
      el('input', { value: o.name_es, placeholder: 'Opción (Español)', 'aria-label': 'Option Spanish', dataset: { k: 'name_es' } }),
      el('input', { value: o.id, placeholder: 'id (auto)', 'aria-label': 'Option id', dataset: { k: 'id' }, readonly: !!o.id }),
      el('input', { value: dollars(o.price_cents), inputmode: 'decimal', 'aria-label': 'Extra price', dataset: { k: 'price' } }),
      el('button', { type: 'button', class: 'btn ghost small', 'aria-label': 'Remove option', onclick: () => row.remove() }, '×'));
    rows.append(row);
  };
  group.options.forEach(addRow);
  if (!group.options.length) addRow();
  const err = el('p', { class: 'error', hidden: true });

  const save = async () => {
    const id = isNew ? slugify(f.name_en.value).replace(/-/g, '_') : group.id;
    const options = [...rows.children].map((r) => {
      const get = (k) => r.querySelector(`[data-k="${k}"]`).value.trim();
      return { id: get('id') || slugify(get('name_en')).replace(/-/g, '_'), name_en: get('name_en'), name_es: get('name_es'), price_cents: toCents(get('price') || '0') };
    }).filter((o) => o.name_en);
    if (!id) { err.textContent = 'Name is required'; err.hidden = false; return; }
    if (options.some((o) => !Number.isInteger(o.price_cents))) { err.textContent = 'Prices must look like 1.50 (or -1.00 for a smaller size)'; err.hidden = false; return; }
    try {
      await call(`/api/admin/modifier-groups/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: { name_en: f.name_en.value, name_es: f.name_es.value, type: f.type.value, required: f.required.checked, max_select: Number(f.max.value) || 0, options, placeholder: f.placeholder.checked },
      });
      toast('Option group saved');
      await loadMenu();
      manageGroups();
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
  };
  const del = async () => {
    if (!confirm(`Delete option group "${group.name_en}"?`)) return;
    try { await call(`/api/admin/modifier-groups/${encodeURIComponent(group.id)}`, { method: 'DELETE' }); await loadMenu(); manageGroups(); } catch { /* toast shown */ }
  };

  openModal(
    el('h2', { text: isNew ? 'New option group' : `Edit: ${group.name_en}` }),
    el('div', { class: 'grid2' },
      field('Title (English)', f.name_en, 'What customers see, e.g. “Choose your meat”'), field('Título (Español)', f.name_es),
      field('Type', f.type), field('Max picks (0 = no limit)', f.max)),
    check('Customer must choose', f.required),
    check('Needs confirmation (yellow flag here only)', f.placeholder),
    el('p', { class: 'muted small', text: 'Options: English name · Spanish name · id · extra price ($0.00 if free)' }),
    rows,
    el('button', { type: 'button', class: 'btn ghost small', onclick: () => addRow() }, '+ Add option'),
    err,
    el('div', { class: 'actions' },
      el('button', { type: 'button', class: 'btn primary', onclick: save }, 'Save'),
      el('button', { type: 'button', class: 'btn ghost', onclick: manageGroups }, 'Back'),
      el('span', { class: 'spacer' }),
      isNew ? null : el('button', { type: 'button', class: 'btn danger', onclick: del }, 'Delete')));
}

// ---------- hours & locations (owner) ----------

async function renderLocationsTab() {
  const data = await call('/api/admin/settings');
  const root = $('#locations-root');
  root.replaceChildren(...data.locations.map(locationPanel), closuresPanel(data.settings));
}

function locationPanel(l) {
  const f = {
    name: el('input', { value: l.name, maxlength: 60 }),
    address: el('input', { value: l.address, maxlength: 120 }),
    city: el('input', { value: l.city, maxlength: 60 }),
    region: el('input', { value: l.region, maxlength: 30 }),
    postal_code: el('input', { value: l.postal_code, maxlength: 15 }),
    phone: el('input', { value: l.phone, maxlength: 30, type: 'tel' }),
    maps_url: el('input', { value: l.maps_url, maxlength: 1000 }),
  };
  const hourRows = DAYS.map((d) => {
    const [open, close] = (l.hours[d] && l.hours[d][0]) || ['10:00', '21:00'];
    const isOpen = !!(l.hours[d] && l.hours[d].length);
    const openBox = el('input', { type: 'checkbox', checked: isOpen });
    const o = el('input', { type: 'time', value: open, disabled: !isOpen, 'aria-label': `${DAY_LABEL[d]} open` });
    const c = el('input', { type: 'time', value: close, disabled: !isOpen, 'aria-label': `${DAY_LABEL[d]} close` });
    openBox.addEventListener('change', () => { o.disabled = c.disabled = !openBox.checked; });
    return { d, openBox, o, c, node: el('div', { class: 'hours-row' }, el('strong', { text: DAY_LABEL[d] }), el('label', { class: 'check' }, openBox, 'Open'), o, c) };
  });
  const err = el('p', { class: 'error', hidden: true });
  const save = async () => {
    const hours = {};
    for (const r of hourRows) hours[r.d] = r.openBox.checked ? [[r.o.value, r.c.value]] : [];
    try {
      await call(`/api/admin/locations/${encodeURIComponent(l.id)}`, {
        method: 'PUT',
        body: {
          name: f.name.value, address: f.address.value, city: f.city.value, region: f.region.value, postal_code: f.postal_code.value,
          phone: f.phone.value, maps_url: f.maps_url.value, lat: l.lat, lng: l.lng, hours, ordering_paused: l.ordering_paused, sort: l.sort,
        },
      });
      err.hidden = true;
      toast(`${f.name.value} saved. Live now.`);
      loadLocations();
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
  };
  return el('section', { class: 'panel' },
    el('h2', { text: l.name }),
    el('div', { class: 'grid2' },
      field('Name', f.name), field('Phone', f.phone),
      field('Street address', f.address), field('City', f.city),
      field('State', f.region), field('ZIP', f.postal_code)),
    field('Google Maps link', f.maps_url, 'Open the restaurant in Google Maps → Share → Copy link'),
    el('h3', { text: 'Hours' }),
    el('div', { class: 'hours-grid' }, hourRows.map((r) => r.node)),
    err,
    el('div', { class: 'actions' }, el('button', { type: 'button', class: 'btn primary', onclick: save }, `Save ${l.name}`)));
}

function closuresPanel(settings) {
  const input = el('textarea', { rows: 3, text: settings.closures.join('\n'), placeholder: '2026-12-25' });
  const save = async () => {
    const closures = input.value.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
    try { await call('/api/admin/settings', { method: 'PUT', body: { closures } }); toast('Holiday closures saved'); } catch { /* toast */ }
  };
  return el('section', { class: 'panel' },
    el('h2', { text: 'Holiday closures' }),
    el('p', { class: 'muted', text: 'Days both locations are closed. One date per line (YYYY-MM-DD). Online ordering turns off automatically on these days.' }),
    field('Closed dates', input),
    el('div', { class: 'actions' }, el('button', { type: 'button', class: 'btn primary', onclick: save }, 'Save closures')));
}

// ---------- settings (owner) ----------

async function renderSettingsTab() {
  const data = await call('/api/admin/settings');
  const s = data.settings;
  const root = $('#settings-root');

  const f = {
    ordering_enabled: el('input', { type: 'checkbox', checked: s.ordering_enabled }),
    allow_pay_at_pickup: el('input', { type: 'checkbox', checked: s.allow_pay_at_pickup }),
    allow_card: el('input', { type: 'checkbox', checked: s.allow_card }),
    card_provider: el('select', {},
      el('option', { value: '', text: '— none —', selected: !s.card_provider }),
      el('option', { value: 'stripe', text: `Stripe ${data.providers.stripe ? '(connected)' : '(not set up)'}`, selected: s.card_provider === 'stripe' }),
      el('option', { value: 'square', text: `Square ${data.providers.square ? '(connected)' : '(not set up)'}`, selected: s.card_provider === 'square' })),
    tax_mode: el('select', {},
      el('option', { value: 'included', text: 'Menu prices already include tax (like the printed menu)', selected: s.tax_mode === 'included' }),
      el('option', { value: 'added', text: 'Add tax on top at checkout', selected: s.tax_mode === 'added' })),
    tax_rate: el('input', { value: (s.tax_rate_bps / 100).toFixed(2), inputmode: 'decimal' }),
    lead_time_min: el('input', { type: 'number', min: 0, max: 240, value: s.lead_time_min }),
    slot_interval_min: el('select', {}, [5, 10, 15, 20, 30, 60].map((n) => el('option', { value: n, text: `${n} minutes`, selected: n === s.slot_interval_min }))),
    last_order_buffer_min: el('input', { type: 'number', min: 0, max: 120, value: s.last_order_buffer_min }),
    max_items: el('input', { type: 'number', min: 1, max: 500, value: s.max_items }),
    max_order: el('input', { value: dollars(s.max_order_cents), inputmode: 'decimal' }),
    notify_email: el('input', { type: 'email', value: s.notify_email, maxlength: 254 }),
    announcement_en: el('input', { value: s.announcement_en, maxlength: 200 }),
    announcement_es: el('input', { value: s.announcement_es, maxlength: 200 }),
  };
  const err = el('p', { class: 'error', hidden: true });

  const save = async () => {
    const rate = Math.round(Number(f.tax_rate.value) * 100);
    const maxOrder = toCents(f.max_order.value);
    if (!f.allow_pay_at_pickup.checked && !f.allow_card.checked) { err.textContent = 'Turn on at least one way to pay.'; err.hidden = false; return; }
    try {
      await call('/api/admin/settings', {
        method: 'PUT',
        body: {
          ordering_enabled: f.ordering_enabled.checked,
          allow_pay_at_pickup: f.allow_pay_at_pickup.checked,
          allow_card: f.allow_card.checked,
          card_provider: f.card_provider.value,
          tax_mode: f.tax_mode.value,
          tax_rate_bps: rate,
          lead_time_min: Number(f.lead_time_min.value),
          slot_interval_min: Number(f.slot_interval_min.value),
          last_order_buffer_min: Number(f.last_order_buffer_min.value),
          max_items: Number(f.max_items.value),
          max_order_cents: maxOrder,
          notify_email: f.notify_email.value,
          announcement_en: f.announcement_en.value,
          announcement_es: f.announcement_es.value,
        },
      });
      err.hidden = true;
      toast('Settings saved. Live now.');
      renderSettingsTab();
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
  };

  const cardReady = s.allow_card && s.card_provider && data.providers[s.card_provider];
  const cardStatus = !s.allow_card ? ['', 'Card payments are off. Customers pay at pickup.']
    : cardReady ? ['good', `Card payments are LIVE via ${s.card_provider}.`]
      : ['bad', 'Card payments are switched on but the provider isn’t connected yet, so customers won’t see the card option. See START-HERE.md → “Turn on card payments”.'];

  root.replaceChildren(
    el('section', { class: 'panel' },
      el('h2', { text: 'Online ordering' }),
      check('Accept online orders', f.ordering_enabled),
      el('div', { class: 'grid2' },
        field('Prep time before first pickup (minutes)', f.lead_time_min, 'ASAP orders are ready this many minutes after ordering.'),
        field('Pickup time choices every', f.slot_interval_min),
        field('Stop online orders this many minutes before closing', f.last_order_buffer_min),
        field('Max items per online order', f.max_items),
        field('Max online order total ($)', f.max_order, 'Bigger orders are asked to call.'))),
    el('section', { class: 'panel' },
      el('h2', { text: 'Payments & tax' }),
      check('Allow “Pay at pickup”', f.allow_pay_at_pickup),
      check('Allow “Pay now by card”', f.allow_card),
      field('Card provider', f.card_provider),
      el('p', { class: `status-line ${cardStatus[0]}`, text: cardStatus[1] }),
      el('div', { class: 'grid2' }, field('Tax', f.tax_mode), field('Tax rate (%)', f.tax_rate))),
    el('section', { class: 'panel' },
      el('h2', { text: 'Alerts & announcements' }),
      field('Email a copy of each new order to', f.notify_email, data.email_configured ? 'Email sending is set up.' : 'Email sending isn’t set up yet (see START-HERE.md). The kitchen screen still gets every order.'),
      el('div', { class: 'grid2' },
        field('Website banner (English)', f.announcement_en, 'e.g. “Closed Dec 25 — Feliz Navidad!” Leave blank to hide.'),
        field('Banner (Español)', f.announcement_es))),
    err,
    el('div', { class: 'actions' }, el('button', { type: 'button', class: 'btn primary', onclick: save }, 'Save settings')),
    passwordPanel());
}

function passwordPanel() {
  const role = el('select', {}, el('option', { value: 'staff', text: 'Staff (kitchen tablet)' }), el('option', { value: 'owner', text: 'Owner (you)' }));
  const current = el('input', { type: 'password', autocomplete: 'current-password' });
  const next = el('input', { type: 'password', autocomplete: 'new-password', minlength: 10 });
  const err = el('p', { class: 'error', hidden: true });
  const save = async () => {
    try {
      await call('/api/admin/password', { method: 'POST', body: { role: role.value, current_password: current.value, new_password: next.value } });
      current.value = next.value = '';
      err.hidden = true;
      toast(`${role.value === 'owner' ? 'Owner' : 'Staff'} password changed. Other devices were signed out.`);
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
  };
  return el('section', { class: 'panel' },
    el('h2', { text: 'Passwords' }),
    el('p', { class: 'muted', text: 'Staff can run the order board and mark items sold out. Only the owner can change prices, hours and settings.' }),
    el('div', { class: 'grid2' },
      field('Change password for', role), field('Your current OWNER password', current),
      field('New password (10+ characters)', next)),
    err,
    el('div', { class: 'actions' }, el('button', { type: 'button', class: 'btn primary', onclick: save }, 'Change password')));
}

// ---------- security monitoring (owner only) ----------
// Everything shown here comes from requests made by strangers (paths, user
// agents), so it is rendered with el()/textContent only, never as raw HTML.

const SEVERITY_ORDER = { high: 0, medium: 1, low: 2, info: 3 };

async function renderSecurityTab(hours = 24) {
  const root = $('#security-root');
  root.replaceChildren(el('p', { class: 'muted', text: 'Loading security events…' }));
  let data;
  try {
    data = await call(`/api/admin/security-events?hours=${hours}`);
  } catch {
    root.replaceChildren(el('p', { class: 'muted', text: 'Could not load security events.' }));
    return;
  }
  const counts = [...data.counts].sort((a, b) => (SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]) || b.n - a.n);
  const range = el('select', { onchange: (e) => renderSecurityTab(Number(e.target.value)) },
    [[24, 'Last 24 hours'], [168, 'Last 7 days'], [720, 'Last 30 days']].map(([h, label]) =>
      el('option', { value: h, text: label, selected: h === hours })));
  root.replaceChildren(
    el('div', { class: 'panel' },
      el('h2', { text: 'Security events' }),
      el('p', { class: 'muted', text: 'Sign-ins, denied requests, rate limits, bad webhook signatures and server errors. Kept for 30 days.' }),
      field('Time range', range),
      counts.length
        ? el('div', { class: 'table-wrap' }, el('table', { class: 'list' },
          el('thead', {}, el('tr', {}, ['Severity', 'Event', 'Count'].map((h) => el('th', { text: h })))),
          el('tbody', {}, counts.map((c) => el('tr', {},
            el('td', { text: c.severity }), el('td', { text: c.type }), el('td', { text: c.n }))))))
        : el('div', { class: 'empty', text: 'No security events in this time range.' }),
      data.top_ips.length ? el('h3', { text: 'Most denied IP addresses' }) : null,
      data.top_ips.length ? el('ul', {}, data.top_ips.map((r) => el('li', { text: `${r.ip}: ${r.n} denied/failed requests` }))) : null,
    ),
    el('div', { class: 'panel' },
      el('h2', { text: 'Recent events' }),
      data.recent.length
        ? el('div', { class: 'table-wrap' }, el('table', { class: 'list' },
          el('thead', {}, el('tr', {}, ['Time', 'Severity', 'Event', 'Status', 'Request', 'IP', 'Detail'].map((h) => el('th', { text: h })))),
          el('tbody', {}, data.recent.map((e) => el('tr', {},
            el('td', { text: new Date(e.ts).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }) }),
            el('td', { text: e.severity }),
            el('td', { text: e.type + (e.role ? ` (${e.role})` : '') }),
            el('td', { text: e.status }),
            el('td', { text: `${e.method} ${e.path}` }),
            el('td', { text: e.ip }),
            el('td', { text: e.detail }))))))
        : el('div', { class: 'empty', text: 'Nothing recorded yet.' }),
    ),
  );
}
