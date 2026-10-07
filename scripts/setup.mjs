// One-time setup of the live site on your free Cloudflare account.
//   npm run setup
// Safe to re-run: it skips anything that already exists.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const run = (args, opts = {}) => execFileSync('npx', ['wrangler', ...args], { encoding: 'utf8', stdio: opts.inherit ? 'inherit' : 'pipe' });

const toml = readFileSync('wrangler.toml', 'utf8');
const project = toml.match(/^name\s*=\s*"([^"]+)"/m)[1];
const dbName = toml.match(/database_name\s*=\s*"([^"]+)"/)[1];

console.log('1/5 Checking Cloudflare login…');
try { run(['whoami']); } catch {
  console.log('   Opening the browser so you can log in to Cloudflare…');
  run(['login'], { inherit: true });
}

console.log(`2/5 Creating database "${dbName}" (skipped if it exists)…`);
let id = '';
try {
  const list = JSON.parse(run(['d1', 'list', '--json']));
  id = (list.find((d) => d.name === dbName) || {}).uuid || '';
} catch { /* older wrangler: fall through to create */ }
if (!id) {
  const out = run(['d1', 'create', dbName]);
  id = (out.match(/database_id\s*=\s*"([0-9a-f-]{36})"/) || out.match(/"database_id":\s*"([0-9a-f-]{36})"/) || [])[1] || '';
}
if (!id) { console.error('Could not read the database id. Run `npx wrangler d1 list` and paste the id into wrangler.toml.'); process.exit(1); }
writeFileSync('wrangler.toml', toml.replace(/database_id\s*=\s*"[^"]*"/, `database_id = "${id}"`));
console.log(`   ✓ database_id saved to wrangler.toml`);

console.log('3/5 Creating tables and loading the menu…');
execFileSync('npm', ['run', 'db:remote'], { stdio: 'inherit' });

console.log(`4/5 Creating Pages project "${project}" (skipped if it exists)…`);
try { run(['pages', 'project', 'create', project, '--production-branch', 'main']); console.log('   ✓ created'); }
catch (e) { console.log('   (already exists or needs no action)'); }

console.log('5/5 Deploying…');
execFileSync('npm', ['run', 'deploy'], { stdio: 'inherit' });

console.log(`
✓ Done! Next:
  • Set the owner password:  npm run set-password -- owner --remote
  • Set the staff password:  npm run set-password -- staff --remote
  • Open the *.pages.dev link printed above (Cloudflare may add letters if the name was taken), plus /admin/
`);
