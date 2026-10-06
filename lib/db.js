// Database read helpers. All queries use bound parameters (no string-built SQL).
import { defaultSettings, BUSINESS_KEY } from './settings.js';

export function parseJson(text, fallback) {
  try {
    const v = JSON.parse(text);
    return v === null || v === undefined ? fallback : v;
  } catch {
    return fallback;
  }
}

export async function getSettings(db) {
  const { results } = await db.prepare('SELECT key, value FROM settings').all();
  const settings = defaultSettings();
  let business = {};
  for (const row of results) {
    if (row.key === BUSINESS_KEY) business = parseJson(row.value, {});
    else if (Object.hasOwn(settings, row.key)) settings[row.key] = parseJson(row.value, settings[row.key]);
  }
  return { settings, business };
}

export async function saveSettings(db, patch) {
  const stmt = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const batch = Object.entries(patch).map(([k, v]) => stmt.bind(k, JSON.stringify(v)));
  if (batch.length) await db.batch(batch);
}

export function rowToLocation(r) {
  return {
    id: r.id,
    name: r.name,
    address: r.address,
    city: r.city,
    region: r.region,
    postal_code: r.postal_code,
    phone: r.phone,
    maps_url: r.maps_url,
    lat: r.lat,
    lng: r.lng,
    hours: parseJson(r.hours, {}),
    ordering_paused: !!r.ordering_paused,
    sort: r.sort,
  };
}

export async function getLocations(db) {
  const { results } = await db.prepare('SELECT * FROM locations ORDER BY sort, name').all();
  return results.map(rowToLocation);
}

export async function getLocation(db, id) {
  const r = await db.prepare('SELECT * FROM locations WHERE id = ?').bind(id).first();
  return r ? rowToLocation(r) : null;
}

function rowToItem(r) {
  return {
    id: r.id,
    category_id: r.category_id,
    name_en: r.name_en,
    name_es: r.name_es,
    desc_en: r.desc_en,
    desc_es: r.desc_es,
    price_cents: r.price_cents,
    image: r.image,
    modifier_groups: parseJson(r.modifier_groups, []),
    sold_out_at: parseJson(r.sold_out_at, []),
    active: !!r.active,
    featured: !!r.featured,
    placeholder: !!r.placeholder,
    sort: r.sort,
  };
}

function rowToGroup(r) {
  return {
    id: r.id,
    name_en: r.name_en,
    name_es: r.name_es,
    type: r.type,
    required: !!r.required,
    max_select: r.max_select,
    options: parseJson(r.options, []),
    placeholder: !!r.placeholder,
  };
}

function rowToCategory(r) {
  return {
    id: r.id,
    name_en: r.name_en,
    name_es: r.name_es,
    note_en: r.note_en,
    note_es: r.note_es,
    sort: r.sort,
    active: !!r.active,
  };
}

/** Full menu. `publicOnly` hides inactive items/categories and owner-only flags. */
export async function getMenu(db, { publicOnly = true } = {}) {
  const [cats, items, groups] = await db.batch([
    db.prepare('SELECT * FROM categories ORDER BY sort, name_en'),
    db.prepare('SELECT * FROM items ORDER BY sort, name_en'),
    db.prepare('SELECT * FROM modifier_groups ORDER BY id'),
  ]);
  const categories = cats.results.map(rowToCategory);
  const activeCats = new Set(categories.filter((c) => c.active).map((c) => c.id));
  let itemList = items.results.map(rowToItem);
  let groupList = groups.results.map(rowToGroup);

  if (publicOnly) {
    itemList = itemList
      .filter((i) => i.active && activeCats.has(i.category_id))
      .map(({ placeholder, active, sort, ...rest }) => rest);
    const used = new Set(itemList.flatMap((i) => i.modifier_groups));
    groupList = groupList.filter((g) => used.has(g.id)).map(({ placeholder, ...rest }) => rest);
    return {
      categories: categories.filter((c) => c.active).map(({ active, sort, ...rest }) => rest),
      items: itemList,
      modifier_groups: groupList,
    };
  }
  return { categories, items: itemList, modifier_groups: groupList };
}

/** Lookup maps used for pricing an order. */
export async function getMenuIndex(db) {
  const menu = await getMenu(db, { publicOnly: false });
  const activeCats = new Set(menu.categories.filter((c) => c.active).map((c) => c.id));
  return {
    itemsById: new Map(menu.items.map((i) => [i.id, { ...i, category_active: activeCats.has(i.category_id) }])),
    groupsById: new Map(menu.modifier_groups.map((g) => [g.id, g])),
  };
}
