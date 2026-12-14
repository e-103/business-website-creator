// Tests for security event logging (lib/securitylog.js + the router hook).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify, buildEvent, recordEvent } from '../lib/securitylog.js';
import { handle } from '../lib/router.js';

const req = (method, url, headers = {}) => new Request(url, { method, headers });

test('classify: sign-in outcomes', () => {
  assert.equal(classify({ method: 'POST', path: '/api/admin/login', status: 200 }).type, 'login_success');
  assert.equal(classify({ method: 'POST', path: '/api/admin/login', status: 401 }).type, 'login_failed');
});

test('classify: denied, limited, webhook, errors, probes', () => {
  assert.equal(classify({ method: 'GET', path: '/api/admin/orders', status: 401 }).type, 'auth_denied');
  assert.equal(classify({ method: 'PUT', path: '/api/admin/settings', status: 403 }).type, 'forbidden');
  assert.equal(classify({ method: 'POST', path: '/api/admin/login', status: 429 }).type, 'rate_limited');
  assert.equal(classify({ method: 'POST', path: '/api/webhooks/stripe', status: 400 }).type, 'bad_webhook_signature');
  assert.equal(classify({ method: 'GET', path: '/api/menu', status: 500 }).type, 'server_error');
  assert.equal(classify({ method: 'GET', path: '/api/.env', status: 404 }).type, 'not_found');
});

test('classify: normal traffic is not logged', () => {
  assert.equal(classify({ method: 'GET', path: '/api/menu', status: 200 }), null);
  assert.equal(classify({ method: 'POST', path: '/api/orders', status: 400 }), null); // customer typo, not security
});

test('buildEvent strips query strings (order tokens) and control whitespace', () => {
  const r = req('GET', 'https://x.test/api/orders/abc?t=SECRETTOKEN', {
    'CF-Connecting-IP': '203.0.113.7', 'User-Agent': 'evil\tTabbed\tagent',
  });
  const e = buildEvent(r, 404, {}, 1000);
  assert.equal(e.path, '/api/orders/abc');
  assert.ok(!JSON.stringify(e).includes('SECRETTOKEN'));
  assert.ok(!e.user_agent.includes('\t'));
  assert.equal(e.ip, '203.0.113.7');
  assert.equal(e.ts, 1000);
});

test('recordEvent never throws when the database fails', async () => {
  const brokenDb = { prepare() { throw new Error('no such table: security_events'); } };
  const origErr = console.error; const origLog = console.log;
  console.error = () => {}; console.log = () => {};
  try {
    await recordEvent(brokenDb, { ts: 1, type: 'x', severity: 'info' });
  } finally { console.error = origErr; console.log = origLog; }
});

test('router records a denied admin request and still returns 401', async () => {
  const inserts = [];
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            first: async () => null, // no session found
            all: async () => ({ results: [] }),
            run: async () => { if (sql.includes('INSERT INTO security_events')) inserts.push(args); },
          };
        },
      };
    },
  };
  const origLog = console.log; console.log = () => {};
  let res;
  try {
    res = await handle({ request: req('GET', 'https://x.test/api/admin/orders'), env: { DB: db } });
  } finally { console.log = origLog; }
  assert.equal(res.status, 401);
  assert.equal(inserts.length, 1);
  assert.equal(inserts[0][1], 'auth_denied');
});
