// Creates a fresh copy of this template for a new business.
//   npm run new-client                       (asks questions)
//   npm run new-client -- --name "Tacos El Güero" --type taqueria --url https://... --city "McAllen, TX" --yes
// Output: clients/<slug>/ (inside this repo) with a blank menu, ready for /new-client in Claude Code to fill in.
import { createInterface } from 'node:readline/promises';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { dirname, join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export const BUSINESS_TYPES = {
  restaurant: 'Restaurant / family restaurant',
  taqueria: 'Taquería',
  snack: 'Snack shop / antojitos / raspa stand',
  'food-truck': 'Food truck',
  bakery: 'Bakery / panadería',
  cafe: 'Coffee, tea or boba shop',
  dessert: 'Ice cream / paletería / desserts',
};

// Never copied into a client folder: build output, secrets, git, and Yum-Yum-only files.
const SKIP = new Set(['node_modules', '.wrangler', 'build', '.git', '.github', '.dev.vars', '.claude', 'clients', 'client-sites',
  'SALES-NOTES.md', 'TO-CONFIRM.md', 'PITCH-SCRIPT.md', 'CLIENT-INTAKE.json', 'CHEATSHEET.md']);

export function slugify(s) {
  return String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out[key] = true;
    else { out[key] = next; i++; }
  }
  return out;
}

function cleanUrl(u) {
  if (!u) return '';
  const withScheme = /^https?:\/\//i.test(u) ? u : `https://${u}`;
  try {
    const url = new URL(withScheme);
    if (!url.hostname.includes('.')) throw new Error();
    return url.toString();
  } catch {
    throw new Error(`"${u}" doesn't look like a website address`);
  }
}

/** A blank business.json that passes validation. Claude fills it in from the intake. */
export function skeletonConfig({ name }) {
  const template = JSON.parse(readFileSync(join(root, 'config/business.json'), 'utf8'));
  return {
    _readme: template._readme,
    business: {
      name,
      tagline_en: '', tagline_es: '',
      founded: null,
      site_url: '',
      instagram: '',
      cuisine: [],
      price_range: '$',
      logo: '/images/logo.svg',
      image: '/images/logo.svg',
      timezone: 'America/Chicago',
    },
    theme: template.theme,
    settings: { ...template.settings, notify_email: '', announcement_en: '', announcement_es: '', closures: [] },
    locations: [],
    modifier_groups: [],
    categories: [],
  };
}

const PLACEHOLDER_LOGO = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><circle cx="60" cy="60" r="56" fill="#f6c21a" stroke="#d7332a" stroke-width="6"/><text x="60" y="72" font-family="Arial, sans-serif" font-size="34" font-weight="bold" text-anchor="middle" fill="#d7332a">LOGO</text></svg>\n`;

export function scaffold({ name, type, url, city, slug, dest }) {
  if (!name) throw new Error('Business name is required');
  if (!BUSINESS_TYPES[type]) throw new Error(`Business type must be one of: ${Object.keys(BUSINESS_TYPES).join(', ')}`);
  slug = slugify(slug || name);
  if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(slug)) throw new Error('Could not make a folder name from that business name; pass --slug');
  const target = resolve(dest || join(root, 'clients', slug));
  if (existsSync(target) && readdirSync(target).length) throw new Error(`${target} already exists. Pick another --slug or delete it first.`);
  // Clients go in clients/<slug>/ (or anywhere outside this repo), never over template files.
  const rel = relative(root, target);
  const inClients = /^clients[\\/][^\\/]+$/.test(rel);
  if (!inClients && !rel.startsWith('..')) throw new Error('The client folder must be clients/<slug>/');

  mkdirSync(target, { recursive: true });
  // Copy each top-level entry separately (clients/ lives inside the template itself).
  const filter = (src) => {
    const rel = relative(root, src);
    // Start with an empty images folder: no other client's photos.
    if (rel.startsWith(join('public', 'images') + '/')) return false;
    return true;
  };
  for (const entry of readdirSync(root)) {
    if (SKIP.has(entry)) continue;
    cpSync(join(root, entry), join(target, entry), { recursive: true, filter });
  }
  mkdirSync(join(target, 'public/images'), { recursive: true });
  writeFileSync(join(target, 'public/images/logo.svg'), PLACEHOLDER_LOGO);

  // Unique Cloudflare names so clients never share a project or database.
  const toml = readFileSync(join(target, 'wrangler.toml'), 'utf8')
    .replace(/^name\s*=\s*"[^"]*"/m, `name = "${slug}"`)
    .replace(/database_name\s*=\s*"[^"]*"/, `database_name = "${slug}-db"`)
    .replace(/database_id\s*=\s*"[^"]*"/, 'database_id = "00000000-0000-0000-0000-000000000000"');
  writeFileSync(join(target, 'wrangler.toml'), toml);

  const pkg = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8'));
  pkg.name = slug;
  pkg.description = `${name}: website + online ordering`;
  writeFileSync(join(target, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');

  writeFileSync(join(target, 'config/business.json'), JSON.stringify(skeletonConfig({ name }), null, 2) + '\n');
  rmSync(join(target, 'public/css/theme.css'), { force: true });

  const intake = {
    business_name: name,
    business_type: type,
    business_type_label: BUSINESS_TYPES[type],
    current_website: url || '',
    city: city || '',
    slug,
    created: new Date().toISOString().slice(0, 10),
    status: 'scaffolded: content not filled in yet (run /new-client in Claude Code)',
  };
  writeFileSync(join(target, 'CLIENT-INTAKE.json'), JSON.stringify(intake, null, 2) + '\n');
  return { target, slug, intake };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const rl = args.yes ? null : createInterface({ input: process.stdin, output: process.stdout });
  const ask = async (q, def = '') => {
    if (!rl) return def;
    const a = (await rl.question(def ? `${q} [${def}]: ` : `${q}: `)).trim();
    return a || def;
  };

  try {
    const name = args.name || await ask('Business name');
    let type = args.type;
    if (!type && rl) {
      const keys = Object.keys(BUSINESS_TYPES);
      keys.forEach((k, i) => console.log(`  ${i + 1}. ${BUSINESS_TYPES[k]}`));
      const pick = await ask('Business type (number)', '1');
      type = keys[Number(pick) - 1] || pick;
    }
    const url = cleanUrl(args.url ?? await ask('Current website (blank if none)'));
    const city = args.city || await ask('City, state', 'Mission, TX');
    const slug = args.slug || await ask('Folder / web address name', slugify(name));
    const { target } = scaffold({ name, type, url, city, slug, dest: args.dest });
    console.log(`\n✓ Created ${target}\n  Next: open that folder in Claude Code and say "fill in this client from CLIENT-INTAKE.json",\n  or run /new-client from the template folder to do everything automatically.`);
  } catch (err) {
    console.error(`✗ ${err.message}`);
    process.exitCode = 1;
  } finally {
    rl?.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
