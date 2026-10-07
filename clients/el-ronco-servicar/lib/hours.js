// Opening hours + pickup time slots. All math is done in the restaurant's local
// time (minutes since midnight) so daylight-saving changes can't shift slots.

export const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const formatterCache = new Map();
function formatter(tz) {
  if (!formatterCache.has(tz)) {
    formatterCache.set(tz, new Intl.DateTimeFormat('en-US', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23',
    }));
  }
  return formatterCache.get(tz);
}

/** { date: '2026-10-06', dow: 'tue', minutes: 870 } for the given instant in tz. */
export function localNow(tz, date = new Date()) {
  const parts = Object.fromEntries(formatter(tz).formatToParts(date).map((p) => [p.type, p.value]));
  const hour = Number(parts.hour) % 24;
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    dow: parts.weekday.slice(0, 3).toLowerCase(),
    minutes: hour * 60 + Number(parts.minute),
  };
}

export function toMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

export function toHHMM(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Valid hours object: { mon: [["10:00","21:00"]], ..., sun: [] } */
export function intervalsFor(hours, dow) {
  const list = (hours && Array.isArray(hours[dow])) ? hours[dow] : [];
  return list
    .map(([open, close]) => [toMinutes(open), toMinutes(close)])
    .filter(([o, c]) => c > o)
    .sort((a, b) => a[0] - b[0]);
}

function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * Everything the ordering UI needs to know about pickup for one location today.
 * Orders are same-day only (ASAP or a scheduled slot later today).
 */
export function pickupWindow(location, settings, tz, now = new Date()) {
  const local = localNow(tz, now);
  const closures = settings.closures || [];
  const closedToday = closures.includes(local.date);
  const intervals = closedToday ? [] : intervalsFor(location.hours, local.dow);

  const lead = settings.lead_time_min;
  const step = settings.slot_interval_min;
  const buffer = settings.last_order_buffer_min;

  const openNow = intervals.some(([o, c]) => local.minutes >= o && local.minutes < c);

  const slots = [];
  for (const [open, close] of intervals) {
    const lastPickup = close - buffer;
    const earliest = Math.max(local.minutes + lead, open + lead);
    let t = Math.ceil(earliest / step) * step;
    for (; t <= lastPickup; t += step) slots.push(toHHMM(t));
  }

  let asap = null;
  const current = intervals.find(([o, c]) => local.minutes >= o && local.minutes < c);
  if (current && local.minutes + lead <= current[1] - buffer) {
    asap = toHHMM(local.minutes + lead);
  }

  return {
    date: local.date,
    now: toHHMM(local.minutes),
    open_now: openNow,
    closed_today: closedToday,
    asap,
    slots,
    today_hours: intervals.map(([o, c]) => [toHHMM(o), toHHMM(c)]),
    next_open: openNow ? null : nextOpen(location, closures, local),
  };
}

function nextOpen(location, closures, local) {
  for (let i = 0; i < 8; i++) {
    const date = addDays(local.date, i);
    if (closures.includes(date)) continue;
    const dow = DAYS[new Date(`${date}T12:00:00Z`).getUTCDay()];
    for (const [o] of intervalsFor(location.hours, dow)) {
      if (i === 0 && o <= local.minutes) continue;
      return { date, dow, time: toHHMM(o) };
    }
  }
  return null;
}
