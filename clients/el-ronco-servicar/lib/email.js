// Optional "new order" email to the owner via Resend (free tier: 3,000 emails/month).
// Needs the RESEND_API_KEY secret and a notify email in Settings. Never throws:
// a failed email must not break ordering (the kitchen dashboard is the primary alert).

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const money = (c) => `$${(c / 100).toFixed(2)}`;

export function orderEmailHtml(order, locationName, business) {
  const rows = order.lines.map((l) => {
    const opts = l.options.map((o) => escapeHtml(o.name_en)).join(', ');
    const note = l.instructions ? `<br><em>Note: ${escapeHtml(l.instructions)}</em>` : '';
    return `<tr><td style="padding:4px 8px">${l.qty}×</td><td style="padding:4px 8px"><strong>${escapeHtml(l.name_en)}</strong>${opts ? `<br>${opts}` : ''}${note}</td><td style="padding:4px 8px;text-align:right">${money(l.line_cents)}</td></tr>`;
  }).join('');
  const pickup = order.pickup_asap ? `ASAP (about ${escapeHtml(order.pickup_time)})` : escapeHtml(order.pickup_time);
  return `<div style="font-family:system-ui,sans-serif;max-width:560px">
  <h2 style="margin:0 0 8px">New order #${order.num} — ${escapeHtml(locationName)}</h2>
  <p style="margin:0 0 12px">Pickup: <strong>${pickup}</strong> on ${escapeHtml(order.pickup_date)}<br>
  ${escapeHtml(order.customer_name)} · ${escapeHtml(order.customer_phone)}<br>
  Payment: ${order.payment_method === 'card' ? 'PAID online by card' : 'Pay at pickup'}</p>
  ${order.notes ? `<p><strong>Order note:</strong> ${escapeHtml(order.notes)}</p>` : ''}
  <table style="border-collapse:collapse;width:100%">${rows}</table>
  <p style="text-align:right;font-size:18px"><strong>Total ${money(order.total_cents)}</strong>${order.tax_included ? ' (tax included)' : ''}</p>
  <p style="color:#666;font-size:12px">${escapeHtml(business.name || '')} online ordering</p></div>`;
}

export async function sendOrderEmail(env, settings, business, order, locationName) {
  if (!env.RESEND_API_KEY || !settings.notify_email) return;
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: env.EMAIL_FROM || 'Online Orders <onboarding@resend.dev>',
        to: [settings.notify_email],
        subject: `New order #${order.num} — ${locationName} — ${money(order.total_cents)}`,
        html: orderEmailHtml(order, locationName, business),
      }),
    });
    if (!res.ok) console.error('Email failed', res.status, await res.text());
  } catch (err) {
    console.error('Email error', err);
  }
}
