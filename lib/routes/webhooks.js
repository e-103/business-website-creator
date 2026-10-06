// Payment provider webhooks. These are the ONLY way an online card order is
// marked paid. Each request's signature is verified before anything is trusted.
import { json, readText } from '../http.js';
import { getSettings, getLocation } from '../db.js';
import { verifyStripeEvent, verifySquareEvent } from '../payments.js';
import { markOrderPaid, markOrderExpired } from '../orders.js';

async function context(ctx) {
  const { settings, business } = await getSettings(ctx.env.DB);
  const locationName = async (id) => (await getLocation(ctx.env.DB, id))?.name || id;
  return { settings, business, locationName };
}

export async function stripeWebhookRoute(ctx) {
  const { env, request } = ctx;
  const raw = await readText(request, 512 * 1024);
  const event = await verifyStripeEvent(raw, request.headers.get('Stripe-Signature'), env.STRIPE_WEBHOOK_SECRET);
  const obj = event.data && event.data.object;
  const token = obj && obj.metadata && obj.metadata.order_token;
  if (!token) return json({ received: true });

  if ((event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded')
      && obj.payment_status === 'paid') {
    await markOrderPaid(ctx, { where: 'token', value: token, amountCents: obj.amount_total, ...(await context(ctx)) });
  } else if (event.type === 'checkout.session.expired' || event.type === 'checkout.session.async_payment_failed') {
    await markOrderExpired(env.DB, 'token', token);
  }
  return json({ received: true });
}

export async function squareWebhookRoute(ctx) {
  const { env, request } = ctx;
  const raw = await readText(request, 512 * 1024);
  // Must exactly match the URL configured in the Square dashboard.
  const notificationUrl = env.SQUARE_WEBHOOK_URL || request.url;
  const event = await verifySquareEvent(raw, request.headers.get('x-square-hmacsha256-signature'),
    env.SQUARE_WEBHOOK_SIGNATURE_KEY, notificationUrl);

  const payment = event.data && event.data.object && event.data.object.payment;
  if ((event.type === 'payment.created' || event.type === 'payment.updated') && payment && payment.order_id) {
    if (payment.status === 'COMPLETED') {
      await markOrderPaid(ctx, {
        where: 'payment_ref', value: payment.order_id,
        amountCents: payment.amount_money && payment.amount_money.amount, ...(await context(ctx)),
      });
    }
  }
  return json({ received: true });
}
