// Sets the owner or staff password for the admin panel.
//   npm run set-password -- owner          (local test database)
//   npm run set-password -- staff --remote (live website)
// The password is hashed here on your computer; only the hash is sent to the database.
import { createInterface } from 'node:readline';
import { execFileSync } from 'node:child_process';
import { hashPassword, verifyPassword } from '../lib/security.js';

const args = process.argv.slice(2);
const role = args.find((a) => a === 'owner' || a === 'staff');
const remote = args.includes('--remote');
if (!role) {
  console.error('Usage: npm run set-password -- owner|staff [--remote]');
  process.exit(1);
}

function ask(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  // Hide typed characters.
  rl._writeToOutput = function (s) { rl.output.write(s.includes(question) ? s : '*'); };
  return new Promise((resolve) => rl.question(question, (a) => { rl.close(); process.stdout.write('\n'); resolve(a); }));
}

const pw = await ask(`New ${role} password (min 10 characters): `);
if (pw.length < 10) { console.error('Too short. Use at least 10 characters (a short phrase works well).'); process.exit(1); }
const again = await ask('Type it again: ');
if (pw !== again) { console.error('Passwords did not match.'); process.exit(1); }

// Owner and staff must differ, or staff would sign in as owner.
const other = role === 'owner' ? 'staff' : 'owner';
try {
  const out = execFileSync('npx', ['wrangler', 'd1', 'execute', 'DB', remote ? '--remote' : '--local', '--json',
    '--command', `SELECT password_hash FROM admin_users WHERE role = '${other}'`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const row = JSON.parse(out)[0]?.results?.[0];
  if (row && await verifyPassword(pw, row.password_hash)) {
    console.error(`That's the same as the ${other} password. Use a different one.`);
    process.exit(1);
  }
} catch { /* table empty or not created yet: nothing to compare */ }

const hash = await hashPassword(pw);
if (!/^pbkdf2\$\d+\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/.test(hash)) throw new Error('unexpected hash format');
const sql = `INSERT INTO admin_users (role, password_hash, updated_at) VALUES ('${role}', '${hash}', ${Date.now()}) ON CONFLICT(role) DO UPDATE SET password_hash = excluded.password_hash, updated_at = excluded.updated_at; DELETE FROM sessions WHERE role = '${role}';`;
execFileSync('npx', ['wrangler', 'd1', 'execute', 'DB', remote ? '--remote' : '--local', '--command', sql], { stdio: 'inherit' });
console.log(`✓ ${role} password set on the ${remote ? 'LIVE' : 'local'} database.`);
