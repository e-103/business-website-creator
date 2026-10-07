// Every owner-editable setting: its default and how it is validated.
// To add a new setting: add it here, then (optionally) to config/business.json.
import { cleanBool, cleanEmail, cleanInt, cleanText, bad, DATE_RE } from './validate.js';

export const SETTINGS = {
  ordering_enabled:      { default: true,  clean: (v) => cleanBool(v, 'ordering_enabled') },
  tax_mode:              { default: 'included', clean: (v) => oneOf(v, ['included', 'added'], 'tax_mode') },
  tax_rate_bps:          { default: 825,   clean: (v) => cleanInt(v, 0, 2000, 'tax_rate_bps') },
  allow_pay_at_pickup:   { default: true,  clean: (v) => cleanBool(v, 'allow_pay_at_pickup') },
  allow_card:            { default: false, clean: (v) => cleanBool(v, 'allow_card') },
  card_provider:         { default: '',    clean: (v) => oneOf(v, ['', 'stripe', 'square'], 'card_provider') },
  lead_time_min:         { default: 20,    clean: (v) => cleanInt(v, 0, 240, 'lead_time_min') },
  slot_interval_min:     { default: 15,    clean: (v) => oneOf(v, [5, 10, 15, 20, 30, 60], 'slot_interval_min') },
  last_order_buffer_min: { default: 15,    clean: (v) => cleanInt(v, 0, 120, 'last_order_buffer_min') },
  max_items:             { default: 40,    clean: (v) => cleanInt(v, 1, 500, 'max_items') },
  max_order_cents:       { default: 30000, clean: (v) => cleanInt(v, 100, 1000000, 'max_order_cents') },
  notify_email:          { default: '',    clean: (v) => cleanEmail(v, { field: 'notify_email' }) },
  announcement_en:       { default: '',    clean: (v) => cleanText(v, 200, { field: 'announcement_en' }) },
  announcement_es:       { default: '',    clean: (v) => cleanText(v, 200, { field: 'announcement_es' }) },
  closures:              { default: [],    clean: cleanClosures },
  turnstile_site_key:    { default: '',    clean: (v) => cleanText(v, 100, { field: 'turnstile_site_key' }) },
};

// Read-only to the admin panel; set from config/business.json at seed time.
export const BUSINESS_KEY = 'business';

function oneOf(v, allowed, field) {
  if (!allowed.includes(v)) throw bad(field, `${field} must be one of: ${allowed.join(', ')}`);
  return v;
}

function cleanClosures(v) {
  if (!Array.isArray(v) || v.length > 60) throw bad('closures', 'closures must be a list of up to 60 dates');
  const out = [...new Set(v.map((d) => {
    if (typeof d !== 'string' || !DATE_RE.test(d)) throw bad('closures', 'Dates must look like 2026-12-25');
    return d;
  }))];
  return out.sort();
}

export function defaultSettings() {
  return Object.fromEntries(Object.entries(SETTINGS).map(([k, s]) => [k, structuredClone(s.default)]));
}

/** Validate a partial update. Unknown keys are rejected so typos never silently pass. */
export function cleanSettingsPatch(patch) {
  const out = {};
  for (const [key, value] of Object.entries(patch)) {
    const spec = Object.hasOwn(SETTINGS, key) ? SETTINGS[key] : null;
    if (!spec) throw bad(key, `Unknown setting: ${key}`);
    out[key] = spec.clean(value);
  }
  return out;
}
