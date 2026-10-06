// Server-side cart pricing. The browser only sends item/option IDs and
// quantities; every price is looked up here so customers can't change prices.
import { HttpError } from './http.js';
import { cleanText } from './validate.js';

const MAX_LINES = 30;
const MAX_QTY_PER_LINE = 20;

function invalid(message, extra) {
  return new HttpError(400, 'invalid_cart', message, extra);
}

export function computeTax(sumCents, settings) {
  const bps = settings.tax_rate_bps;
  if (settings.tax_mode === 'added') {
    const tax = Math.round((sumCents * bps) / 10000);
    return { subtotal: sumCents, tax, total: sumCents + tax, included: false };
  }
  // Prices already include tax: report the tax portion for the receipt.
  const preTax = Math.round((sumCents * 10000) / (10000 + bps));
  return { subtotal: sumCents, tax: sumCents - preTax, total: sumCents, included: true };
}

/**
 * @param {Array} lines  [{ item_id, qty, options: [optionId], instructions }]
 * @param {object} menu  { itemsById: Map, groupsById: Map }
 * @returns {{ lines: Array, subtotal: number, tax: number, total: number, included: boolean, count: number }}
 */
export function priceCart(lines, menu, locationId, settings) {
  if (!Array.isArray(lines) || lines.length === 0) throw invalid('Your cart is empty');
  if (lines.length > MAX_LINES) throw invalid(`Too many different items (max ${MAX_LINES})`);

  let sum = 0;
  let count = 0;
  const out = [];

  for (const raw of lines) {
    if (!raw || typeof raw !== 'object') throw invalid('Bad cart line');
    const item = menu.itemsById.get(raw.item_id);
    if (!item || !item.active || !item.category_active) {
      throw invalid('An item in your cart is no longer available', { item_id: String(raw.item_id).slice(0, 64) });
    }
    if (item.sold_out_at.includes(locationId)) {
      throw invalid(`${item.name_en} is sold out at this location`, { item_id: item.id, reason: 'sold_out' });
    }
    const qty = raw.qty;
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY_PER_LINE) {
      throw invalid(`Quantity must be 1–${MAX_QTY_PER_LINE}`, { item_id: item.id });
    }

    const chosen = Array.isArray(raw.options) ? raw.options : [];
    if (chosen.length > 50 || chosen.some((o) => typeof o !== 'string')) throw invalid('Bad options', { item_id: item.id });
    if (new Set(chosen).size !== chosen.length) throw invalid('Duplicate option', { item_id: item.id });

    // Option IDs are only unique inside a group, so match "groupId:optionId".
    const selected = [];
    const remaining = new Set(chosen);
    for (const groupId of item.modifier_groups) {
      const group = menu.groupsById.get(groupId);
      if (!group) continue;
      const picks = group.options.filter((o) => remaining.has(`${group.id}:${o.id}`));
      picks.forEach((o) => remaining.delete(`${group.id}:${o.id}`));
      if (group.required && picks.length === 0) {
        throw invalid(`${item.name_en}: please choose "${group.name_en}"`, { item_id: item.id, group: group.id });
      }
      if (group.type === 'single' && picks.length > 1) {
        throw invalid(`Choose only one: ${group.name_en}`, { item_id: item.id, group: group.id });
      }
      if (group.type === 'multi' && group.max_select > 0 && picks.length > group.max_select) {
        throw invalid(`Choose up to ${group.max_select}: ${group.name_en}`, { item_id: item.id, group: group.id });
      }
      for (const o of picks) {
        selected.push({ group: group.id, id: o.id, name_en: o.name_en, name_es: o.name_es, price_cents: o.price_cents });
      }
    }
    if (remaining.size > 0) throw invalid('An option in your cart is no longer available', { item_id: item.id });

    const unit = item.price_cents + selected.reduce((s, o) => s + o.price_cents, 0);
    if (unit < 0) throw invalid('Bad price', { item_id: item.id });
    const lineTotal = unit * qty;
    sum += lineTotal;
    count += qty;

    out.push({
      item_id: item.id,
      name_en: item.name_en,
      name_es: item.name_es,
      qty,
      unit_cents: unit,
      line_cents: lineTotal,
      options: selected,
      instructions: cleanText(raw.instructions, 140, { field: 'instructions' }),
    });
  }

  if (count > settings.max_items) throw invalid(`Online orders are limited to ${settings.max_items} items. Please call us for large orders.`);
  const totals = computeTax(sum, settings);
  if (totals.total > settings.max_order_cents) {
    throw invalid(`Online orders are limited to $${(settings.max_order_cents / 100).toFixed(2)}. Please call us for large orders.`);
  }
  return { lines: out, count, ...totals };
}
