-- Initial schema. NEVER edit a migration after it has been applied to the live
-- database. To change the schema, add a new file: migrations/0002_<what>.sql

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL            -- JSON-encoded
);

CREATE TABLE IF NOT EXISTS locations (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  address         TEXT NOT NULL DEFAULT '',
  city            TEXT NOT NULL DEFAULT '',
  region          TEXT NOT NULL DEFAULT '',
  postal_code     TEXT NOT NULL DEFAULT '',
  phone           TEXT NOT NULL DEFAULT '',
  maps_url        TEXT NOT NULL DEFAULT '',
  lat             REAL,
  lng             REAL,
  hours           TEXT NOT NULL DEFAULT '{}',   -- JSON {"mon":[["10:00","21:00"]], ...}
  ordering_paused INTEGER NOT NULL DEFAULT 0,
  sort            INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS categories (
  id      TEXT PRIMARY KEY,
  name_en TEXT NOT NULL,
  name_es TEXT NOT NULL DEFAULT '',
  note_en TEXT NOT NULL DEFAULT '',
  note_es TEXT NOT NULL DEFAULT '',
  sort    INTEGER NOT NULL DEFAULT 0,
  active  INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS modifier_groups (
  id          TEXT PRIMARY KEY,
  name_en     TEXT NOT NULL,
  name_es     TEXT NOT NULL DEFAULT '',
  type        TEXT NOT NULL DEFAULT 'multi' CHECK (type IN ('single','multi')),
  required    INTEGER NOT NULL DEFAULT 0,
  max_select  INTEGER NOT NULL DEFAULT 0,       -- 0 = no limit (multi only)
  options     TEXT NOT NULL DEFAULT '[]',       -- JSON [{id,name_en,name_es,price_cents}]
  placeholder INTEGER NOT NULL DEFAULT 0        -- 1 = needs owner confirmation
);

CREATE TABLE IF NOT EXISTS items (
  id              TEXT PRIMARY KEY,
  category_id     TEXT NOT NULL REFERENCES categories(id),
  name_en         TEXT NOT NULL,
  name_es         TEXT NOT NULL DEFAULT '',
  desc_en         TEXT NOT NULL DEFAULT '',
  desc_es         TEXT NOT NULL DEFAULT '',
  price_cents     INTEGER NOT NULL CHECK (price_cents >= 0),
  image           TEXT NOT NULL DEFAULT '',
  modifier_groups TEXT NOT NULL DEFAULT '[]',   -- JSON array of modifier_groups.id
  sold_out_at     TEXT NOT NULL DEFAULT '[]',   -- JSON array of locations.id
  active          INTEGER NOT NULL DEFAULT 1,
  featured        INTEGER NOT NULL DEFAULT 0,
  placeholder     INTEGER NOT NULL DEFAULT 0,
  sort            INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS items_category ON items(category_id, sort);

CREATE TABLE IF NOT EXISTS orders (
  num            INTEGER PRIMARY KEY AUTOINCREMENT,
  token          TEXT NOT NULL UNIQUE,          -- unguessable id used in customer links
  location_id    TEXT NOT NULL,
  status         TEXT NOT NULL,                 -- awaiting_payment|new|preparing|ready|completed|cancelled
  customer_name  TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  customer_email TEXT NOT NULL DEFAULT '',
  notes          TEXT NOT NULL DEFAULT '',
  lines          TEXT NOT NULL,                 -- JSON snapshot of what was ordered
  subtotal_cents INTEGER NOT NULL,
  tax_cents      INTEGER NOT NULL,
  total_cents    INTEGER NOT NULL,
  tax_included   INTEGER NOT NULL DEFAULT 1,
  pickup_date    TEXT NOT NULL,                 -- local YYYY-MM-DD
  pickup_time    TEXT NOT NULL,                 -- local HH:MM
  pickup_asap    INTEGER NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL,                 -- pickup|card
  payment_status TEXT NOT NULL,                 -- unpaid|pending|paid|expired
  payment_provider TEXT NOT NULL DEFAULT '',
  payment_ref    TEXT NOT NULL DEFAULT '',
  checkout_url   TEXT NOT NULL DEFAULT '',
  lang           TEXT NOT NULL DEFAULT 'en',
  created_at     INTEGER NOT NULL,              -- unix ms
  updated_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS orders_status ON orders(status, created_at);
CREATE INDEX IF NOT EXISTS orders_payment_ref ON orders(payment_ref);

CREATE TABLE IF NOT EXISTS admin_users (
  role          TEXT PRIMARY KEY CHECK (role IN ('owner','staff')),
  password_hash TEXT NOT NULL,                  -- pbkdf2$iterations$salt$hash
  updated_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  role       TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rate_limits (
  key          TEXT PRIMARY KEY,
  count        INTEGER NOT NULL,
  window_start INTEGER NOT NULL
);
