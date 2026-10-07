// Guard-rail tests for the website files. These catch the mistakes that most
// often break a live site after an edit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateConfig, buildSeed } from '../scripts/build.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const config = JSON.parse(read('config/business.json'));

test('config/business.json is valid', () => {
  assert.deepEqual(validateConfig(config), []);
});

test('every image referenced in config exists', () => {
  const imgs = config.categories.flatMap((c) => c.items).map((i) => i.image).filter((s) => s && s.startsWith('/'));
  imgs.push(config.business.logo, config.business.image);
  for (const p of imgs) assert.ok(existsSync(join(root, 'public', p)), `missing public${p}`);
});

test('seed SQL escapes quotes safely', () => {
  const sql = buildSeed({ ...config, categories: [{ id: 'x', name_en: "Carlos' Specials", items: [{ id: 'y', name_en: "It's'; DROP TABLE items;--", price_cents: 1 }] }] });
  assert.ok(sql.includes("'Carlos'' Specials'"));
  assert.ok(sql.includes("'It''s''; DROP TABLE items;--'"));
});

test('English and Spanish have the same text keys', async () => {
  // i18n.js touches browser globals only inside functions, so it imports fine in Node.
  const { STRINGS } = await import('../public/js/i18n.js');
  const en = Object.keys(STRINGS.en).sort();
  const es = Object.keys(STRINGS.es).sort();
  assert.deepEqual(es.filter((k) => !en.includes(k)), [], 'keys only in Spanish');
  assert.deepEqual(en.filter((k) => !es.includes(k)), [], 'keys missing Spanish translation');
});

test('every data-i18n key used in HTML/JS exists', async () => {
  const { STRINGS } = await import('../public/js/i18n.js');
  const files = ['public/index.html', 'public/order.html', 'public/js/app.js', 'public/js/order-status.js'];
  for (const f of files) {
    const src = read(f);
    const keys = [...src.matchAll(/data-i18n(?:-placeholder)?="([^"]+)"/g), ...src.matchAll(/\bt\('([a-zA-Z_.]+)'/g)].map((m) => m[1]);
    for (const k of keys) assert.ok(k in STRINGS.en, `${f}: unknown text key "${k}"`);
  }
});

test('no unsafe HTML injection in browser code (XSS guard)', () => {
  const dir = join(root, 'public/js');
  for (const f of readdirSync(dir)) {
    const src = readFileSync(join(dir, f), 'utf8');
    for (const bad of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'eval(', 'new Function']) {
      assert.ok(!src.includes(bad), `public/js/${f} uses ${bad}. Build elements with el() instead.`);
    }
  }
});

test('no inline scripts or styles in HTML (required by the Content-Security-Policy)', () => {
  const pages = ['public/index.html', 'public/order.html', 'public/admin/index.html', 'public/404.html'];
  for (const p of pages) {
    const src = read(p);
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(src), `${p} has an inline <script>`);
    assert.ok(!/\sstyle="/i.test(src), `${p} has an inline style=""`);
    assert.ok(!/\son[a-z]+="/i.test(src), `${p} has an inline event handler`);
  }
});

test('security headers are configured', () => {
  const h = read('public/_headers');
  for (const k of ['Content-Security-Policy', 'X-Content-Type-Options', 'frame-ancestors', 'Strict-Transport-Security']) assert.ok(h.includes(k), k);
  assert.ok(!h.includes("'unsafe-inline'") && !h.includes("'unsafe-eval'"), 'CSP must not allow unsafe-inline/eval scripts');
});

test('no secrets committed', () => {
  const files = ['wrangler.toml', 'config/business.json', ...readdirSync(join(root, 'lib')).filter((f) => f.endsWith('.js')).map((f) => `lib/${f}`)];
  for (const f of files) {
    const src = read(f);
    assert.ok(!/sk_live_[0-9a-zA-Z]{10,}|sk_test_[0-9a-zA-Z]{10,}|EAAA[0-9a-zA-Z_-]{20,}|re_[0-9a-zA-Z]{20,}/.test(src), `${f} looks like it contains an API key`);
  }
  assert.ok(read('.gitignore').includes('.dev.vars'), '.dev.vars must be git-ignored');
});

test('every SQL query uses bound parameters (no string-built values)', () => {
  const dir = join(root, 'lib');
  const files = [...readdirSync(dir).filter((f) => f.endsWith('.js')).map((f) => join(dir, f)),
    ...readdirSync(join(dir, 'routes')).map((f) => join(dir, 'routes', f))];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/prepare\(\s*`([^`]*)`/g)) {
      const interpolations = [...m[1].matchAll(/\$\{([^}]+)\}/g)].map((x) => x[1].trim());
      // The only allowed interpolation is a column name chosen from a fixed whitelist.
      for (const expr of interpolations) assert.ok(['column', 'col'].includes(expr), `${f}: SQL interpolates \${${expr}}. Use ? parameters.`);
    }
  }
});

test('new-client scaffold helpers', async () => {
  const { slugify, BUSINESS_TYPES, skeletonConfig } = await import('../scripts/new-client.mjs');
  assert.equal(slugify('Tacos El Güero #2!'), 'tacos-el-guero-2');
  assert.ok(BUSINESS_TYPES.taqueria && !BUSINESS_TYPES.salon);
  assert.deepEqual(validateConfig(skeletonConfig({ name: 'Test' })), []);
});
