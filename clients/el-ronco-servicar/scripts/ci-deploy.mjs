// Non-interactive deploy, used by GitHub Actions (.github/workflows/deploy.yml).
// Run from a site folder (the template root or clients/<slug>). Needs env:
//   CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID       (read by wrangler)
//   DEMO_OWNER_PASSWORD, DEMO_STAFF_PASSWORD          (only used the FIRST time, to create logins)
// Safe to run again and again: it finds the existing database, never overwrites the
// owner's menu edits (seed is INSERT OR IGNORE), and never replaces existing passwords.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { hashPassword } from '../lib/security.js';

const summary = (line) => { if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, line + '\n'); };

const stripAnsi = (s) => String(s || '').replace(/\x1B\[[0-9;]*m/g, '');

/** Turn Cloudflare's error into a plain-English fix, then stop. */
function explain(err, what) {
  const text = stripAnsi(`${err.stdout || ''}\n${err.stderr || ''}\n${err.message || ''}`);
  let hint = 'See the error above.';
  if (/Authentication error|code: 10000|code: 6003|code: 6111|code: 9109|Invalid access token|Unable to authenticate/i.test(text)) {
    hint = 'Cloudflare rejected the login. Fix the GitHub secrets:\n' +
      '  • CLOUDFLARE_API_TOKEN: must be the token VALUE shown once after "Create Token" (not its name/ID), no spaces.\n' +
      '  • The token needs BOTH permissions: Account → Cloudflare Pages → Edit, and Account → D1 → Edit.\n' +
      '  • CLOUDFLARE_ACCOUNT_ID: the 32-character Account ID from Workers & Pages (not a Zone ID).';
  } else if (/Invalid account ID|code: 7003|Could not route|account.*not found|No account/i.test(text)) {
    hint = 'CLOUDFLARE_ACCOUNT_ID looks wrong. Copy it again from Cloudflare → Workers & Pages → Account ID.';
  } else if (/code: 10000.*pages|pages.*not authorized|code: 8000/i.test(text)) {
    hint = 'The token is missing the "Cloudflare Pages → Edit" permission.';
  }
  const detail = text.split('\n').filter((l) => /ERROR|error|failed|✘/.test(l)).slice(0, 6).join('\n');
  console.error(`\n✘ Failed while ${what}.\n${detail}\n\n👉 ${hint}\n`);
  summary(`### ❌ Deploy failed while ${what}\n\n${hint.replace(/\n/g, '\n\n')}`);
  process.exit(1);
}

const wrangler = (args, { inherit = false, what = 'talking to Cloudflare' } = {}) => {
  try {
    return execFileSync('npx', ['wrangler', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    if (inherit && err.stdout) process.stdout.write(err.stdout);
    explain(err, what);
  }
};
const npm = (args) => execFileSync('npm', args, { stdio: 'inherit' });

for (const key of ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID']) {
  // Forgive spaces/line breaks picked up when copy-pasting the secret.
  process.env[key] = (process.env[key] || '').trim();
  if (!process.env[key]) { console.error(`Missing ${key}. Add it in GitHub → Settings → Secrets and variables → Actions.`); process.exit(1); }
}
if (!/^[0-9a-f]{32}$/i.test(process.env.CLOUDFLARE_ACCOUNT_ID)) {
  const v = process.env.CLOUDFLARE_ACCOUNT_ID;
  const msg = `CLOUDFLARE_ACCOUNT_ID should be exactly 32 letters/numbers (0-9, a-f). The saved value is ${v.length} characters` +
    `${/\s/.test(v) ? ' and contains spaces' : ''}${/[^0-9a-z]/i.test(v) ? ' and contains symbols like : / or -' : ''}.\n` +
    '👉 Cloudflare → Workers & Pages → right side "Account ID" → click Copy → paste ONLY that into the GitHub secret.';
  console.error(`\n✘ ${msg}\n`);
  summary(`### ❌ Account ID is not in the right format\n\n${msg.replace(/\n/g, '\n\n')}`);
  process.exit(1);
}

const tomlPath = 'wrangler.toml';
let toml = readFileSync(tomlPath, 'utf8');
const project = toml.match(/^name\s*=\s*"([^"]+)"/m)[1];
const dbName = toml.match(/database_name\s*=\s*"([^"]+)"/)[1];
console.log(`▶ Deploying "${project}"`);

// 1. Tests first. A failing test stops the deploy and the live site stays as-is.
npm(['run', 'check']);

// 2. Database: find it by name or create it.
let dbId = (JSON.parse(wrangler(['d1', 'list', '--json'], { what: 'checking your Cloudflare login (listing databases)' }))
  .find((d) => d.name === dbName) || {}).uuid || '';
if (!dbId) {
  const out = wrangler(['d1', 'create', dbName], { what: `creating the database "${dbName}"` });
  dbId = (out.match(/"?database_id"?\s*[=:]\s*"([0-9a-f-]{36})"/) || [])[1] || '';
  if (!dbId) dbId = (JSON.parse(wrangler(['d1', 'list', '--json'])).find((d) => d.name === dbName) || {}).uuid || '';
  if (!dbId) { console.error('Could not create the database'); process.exit(1); }
  console.log(`  created database ${dbName}`);
}
toml = toml.replace(/database_id\s*=\s*"[^"]*"/, `database_id = "${dbId}"`);
writeFileSync(tomlPath, toml);

// 3. Schema + first-time menu.
console.log(wrangler(['d1', 'migrations', 'apply', 'DB', '--remote'], { inherit: true, what: 'setting up database tables' }));
wrangler(['d1', 'execute', 'DB', '--remote', '--file=build/seed.sql'], { inherit: true, what: 'loading the menu' });
console.log('  menu loaded');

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
try {
  execFileSync('npx', ['wrangler', 'pages', 'project', 'create', project, '--production-branch', 'main'], { stdio: 'pipe' });
  console.log(`  created Pages project ${project}`);
} catch (err) {
  if (!/already exists|code: 8000002/i.test(stripAnsi(`${err.stdout}${err.stderr}`))) explain(err, `creating the Pages project "${project}"`);
}
const out = wrangler(['pages', 'deploy', '--branch', 'main', '--commit-dirty=true'], { what: 'uploading the website' });
console.log(out);
// Cloudflare adds a suffix when a name is taken (e.g. yumyum → yumyum-blp), so read the
// real address from the deploy output: https://<hash>.<real-name>.pages.dev
const urls = [...out.matchAll(/https:\/\/[a-z0-9.-]+\.pages\.dev/g)].map((m) => m[0]);
const real = (urls[0] || '').match(/^https:\/\/[a-z0-9]+\.([a-z0-9-]+)\.pages\.dev$/);
const site = real ? `https://${real[1]}.pages.dev` : `https://${project}.pages.dev`;
console.log(`✓ Live: ${site}`);
summary(`### ✅ ${project} is live\n- Website: ${site}\n- Kitchen / admin: ${site}/admin/\n${urls.length ? `- This deploy: ${urls[0]}\n` : ''}`);
