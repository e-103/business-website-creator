// Customer order status page: /order.html?t=<token>. Polls until the order is done.
import { initLang, setLang, lang, t, pick } from './i18n.js';
import { el, $, money, time12, api } from './util.js';

const STEPS = ['new', 'preparing', 'ready', 'completed'];
const params = new URLSearchParams(location.search);
const token = params.get('t') || '';
let order = null;
let timer = null;

initLang();
document.addEventListener('DOMContentLoaded', () => {
  const toggle = $('#lang-toggle');
  const label = () => { toggle.textContent = lang() === 'es' ? 'EN' : 'ES'; };
  label();
  toggle.addEventListener('click', () => { setLang(lang() === 'es' ? 'en' : 'es'); label(); render(); });
  load();
});

async function load() {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return renderMissing();
  try {
    order = await api(`/api/orders/${encodeURIComponent(token)}`);
    render();
  } catch (err) {
    if (err.status === 404) return renderMissing();
    // Network hiccup: keep showing the last state and try again.
  }
  clearTimeout(timer);
  if (!order || !['completed', 'cancelled'].includes(order.status)) {
    timer = setTimeout(load, order && order.status === 'awaiting_payment' ? 4000 : 15000);
  }
}

function renderMissing() {
  $('#status-root').replaceChildren(el('div', { class: 'status-card' },
    el('p', { text: t('status.notFound') }),
    el('a', { class: 'btn btn-primary', href: '/' }, t('status.orderMore'))));
}

function render() {
  if (!order) return;
  document.title = `${t('status.title', { num: order.num })} | El Ronco Servi-Car`;
  const s = order.status;
  const stepIndex = STEPS.indexOf(s);
  const loc = order.location;

  const header = el('div', { class: `status-hero status-${s}` },
    el('p', { class: 'status-num', text: t('status.title', { num: order.num }) }),
    el('h1', { text: t(`status.${s}`) }),
    el('p', { text: t(`status.${s}Help`) }));

  const progress = s === 'cancelled' || s === 'awaiting_payment' ? null
    : el('ol', { class: 'steps' }, STEPS.map((step, i) => el('li', {
      class: i < stepIndex ? 'done' : i === stepIndex ? 'current' : '',
      'aria-current': i === stepIndex ? 'step' : undefined,
    }, t(`status.${step}`))));

  const payNotice = [];
  if (s === 'awaiting_payment') {
    if (params.get('canceled')) payNotice.push(el('p', { class: 'form-error', text: t('status.canceledPay') }));
    if (order.checkout_url && /^https:\/\//.test(order.checkout_url)) {
      payNotice.push(el('a', { class: 'btn btn-primary btn-lg btn-block', href: order.checkout_url }, t('status.payNow')));
    }
  }

  const pickupText = order.pickup_asap ? t('status.asap', { time: time12(order.pickup_time) }) : time12(order.pickup_time);
  const details = el('div', { class: 'status-card' },
    el('p', { class: 'status-thanks', text: t('status.thanks', { name: order.first_name }) }),
    el('dl', { class: 'status-facts' },
      el('div', {}, el('dt', { text: t('status.pickup') }), el('dd', { text: `${pickupText} · ${order.pickup_date}` })),
      loc ? el('div', {}, el('dt', { text: t('checkout.location') }), el('dd', {},
        el('strong', { text: loc.name }), el('br'), [loc.address, loc.city].filter(Boolean).join(', '))) : null,
      el('div', {}, el('dt', { text: t('checkout.pay') }), el('dd', {
        text: order.payment_method === 'card'
          ? (order.payment_status === 'paid' ? t('status.paidCard') : t('status.awaiting_payment'))
          : t('status.payAtPickup'),
      }))),
    loc ? el('div', { class: 'loc-actions' },
      loc.maps_url ? el('a', { class: 'btn btn-ghost', href: loc.maps_url, target: '_blank', rel: 'noopener' }, t('loc.directions')) : null,
      loc.phone ? el('a', { class: 'btn btn-ghost', href: `tel:${loc.phone.replace(/[^\d+]/g, '')}` }, `${t('loc.call')} ${loc.phone}`) : null) : null);

  const items = el('div', { class: 'status-card' },
    el('h2', { text: t('status.items') }),
    el('ul', { class: 'cart-lines' }, order.lines.map((l) => el('li', { class: 'cart-line' },
      el('div', { class: 'cart-line-main' },
        el('span', { class: 'cart-qty', text: `${l.qty}×` }),
        el('div', {},
          el('div', { class: 'cart-name', text: pick(l, 'name') }),
          l.options.length ? el('div', { class: 'cart-opts', text: l.options.map((o) => pick(o, 'name')).join(', ') }) : null,
          l.instructions ? el('div', { class: 'cart-opts', text: `“${l.instructions}”` }) : null),
        el('span', { class: 'cart-price', text: money(l.line_cents) }))))),
    order.notes ? el('p', { class: 'cart-opts', text: order.notes }) : null,
    el('dl', { class: 'cart-summary' },
      order.tax_included ? null : el('div', {}, el('dt', { text: t('cart.subtotal') }), el('dd', { text: money(order.subtotal_cents) })),
      order.tax_included ? null : el('div', {}, el('dt', { text: t('cart.tax') }), el('dd', { text: money(order.tax_cents) })),
      el('div', { class: 'cart-total' }, el('dt', { text: t('cart.total') }), el('dd', { text: money(order.total_cents) })),
      order.tax_included ? el('p', { class: 'fine', text: t('cart.taxIncluded', { amount: money(order.tax_cents) }) }) : null));

  const footer = el('div', { class: 'status-foot' },
    ['completed', 'cancelled'].includes(s) ? null : el('p', { class: 'fine', text: t('status.save') }),
    el('a', { class: 'btn btn-ghost', href: '/' }, t('status.orderMore')));

  $('#status-root').replaceChildren(header, ...payNotice, progress || '', details, items, footer);
}
