// Non-interactive deploy, used by GitHub Actions (.github/workflows/deploy.yml).
// Run from a site folder (the template root or clients/<slug>). Needs env:
//   CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID       (read by wrangler)
//   DEMO_OWNER_PASSWORD, DEMO_STAFF_PASSWORD          (only used the FIRST time, to create logins)
// Safe to run again and again: it finds the existing database, never overwrites the
// owner's menu edits (seed is INSERT OR IGNORE), and never replaces existing passwords.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { hashPassword } from '../lib/security.js';

const wrangler = (args, { inherit = false } = {}) =>
  execFileSync('npx', ['wrangler', ...args], { encoding: 'utf8', stdio: inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'] });
const npm = (args) => execFileSync('npm', args, { stdio: 'inherit' });
const summary = (line) => { if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, line + '\n'); };

for (const key of ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID']) {
  if (!process.env[key]) { console.error(`Missing ${key}. Add it in GitHub → Settings → Secrets and variables → Actions.`); process.exit(1); }
}

const tomlPath = 'wrangler.toml';
let toml = readFileSync(tomlPath, 'utf8');
const project = toml.match(/^name\s*=\s*"([^"]+)"/m)[1];
const dbName = toml.match(/database_name\s*=\s*"([^"]+)"/)[1];
console.log(`▶ Deploying "${project}"`);

// 1. Tests first. A failing test stops the deploy and the live site stays as-is.
npm(['run', 'check']);

// 2. Database: find it by name or create it.
let dbId = '';
try { dbId = (JSON.parse(wrangler(['d1', 'list', '--json'])).find((d) => d.name === dbName) || {}).uuid || ''; } catch { /* create below */ }
if (!dbId) {
  const out = wrangler(['d1', 'create', dbName]);
  dbId = (out.match(/"?database_id"?\s*[=:]\s*"([0-9a-f-]{36})"/) || [])[1] || '';
  if (!dbId) dbId = (JSON.parse(wrangler(['d1', 'list', '--json'])).find((d) => d.name === dbName) || {}).uuid || '';
  if (!dbId) { console.error('Could not create the database'); process.exit(1); }
  console.log(`  created database ${dbName}`);
}
toml = toml.replace(/database_id\s*=\s*"[^"]*"/, `database_id = "${dbId}"`);
writeFileSync(tomlPath, toml);

// 3. Schema + first-time menu.
wrangler(['d1', 'migrations', 'apply', 'DB', '--remote'], { inherit: true });
wrangler(['d1', 'execute', 'DB', '--remote', '--file=build/seed.sql'], { inherit: true });

// 4. First-time logins (skipped if any password already exists).
const existing = JSON.parse(wrangler(['d1', 'execute', 'DB', '--remote', '--json', '--command', 'SELECT COUNT(*) AS n FROM admin_users']))[0].results[0].n;
if (existing === 0) {
  const owner = process.env.DEMO_OWNER_PASSWORD || '';
  const staff = process.env.DEMO_STAFF_PASSWORD || '';
  if (owner.length >= 10 && staff.length >= 10 && owner !== staff) {
    const now = Date.now();
    const sql = `INSERT OR IGNORE INTO admin_users (role, password_hash, updated_at) VALUES ('owner', '${await hashPassword(owner)}', ${now}), ('staff', '${await hashPassword(staff)}', ${now});`;
    if (!/^[A-Za-z0-9 ',()$=+/;_.]+$/.test(sql.replace(/\n/g, ' '))) throw new Error('unexpected characters in SQL');
    wrangler(['d1', 'execute', 'DB', '--remote', '--command', sql]);
    console.log('  set demo owner + staff passwords (change them in /admin/ → Settings at handover)');
  } else {
    console.log('  ⚠ No admin passwords set: add DEMO_OWNER_PASSWORD and DEMO_STAFF_PASSWORD secrets (10+ chars, different).');
  }
}

// 5. Pages project + deploy to production.
try { wrangler(['pages', 'project', 'create', project, '--production-branch', 'main']); console.log(`  created Pages project ${project}`); } catch { /* already exists */ }
const out = wrangler(['pages', 'deploy', '--branch', 'main', '--commit-dirty=true']);
console.log(out);
const urls = [...out.matchAll(/https:\/\/[a-z0-9.-]+\.pages\.dev/g)].map((m) => m[0]);
const site = `https://${project}.pages.dev`;
console.log(`✓ Live: ${site}`);
summary(`### ✅ ${project} is live\n- Website: ${site}\n- Kitchen / admin: ${site}/admin/\n${urls.length ? `- This deploy: ${urls[0]}\n` : ''}`);
