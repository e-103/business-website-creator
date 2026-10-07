# CLAUDE.md: how to change this project safely

Restaurant website + online ordering on Cloudflare Pages (static `public/`) +
Pages Functions (`functions/` → `lib/`) + D1 (SQLite). No framework, no build
step for the frontend, and the only dependency is wrangler. Keep it that way:
fewer moving parts means fewer bugs for a non-developer owner.

## Layout
- `config/business.json`: starting data (business info, theme colors, locations, menu, settings). Turned into `build/seed.sql` + `public/css/theme.css` by `npm run build`. Seed uses INSERT OR IGNORE, so **it never overwrites live edits**. To change live data, use the admin panel or a migration.
- `migrations/`: D1 schema. **Never edit an applied migration.** Add `000N_name.sql`; `npm run deploy` applies it.
- `lib/router.js`: every API route. Handlers are in `lib/routes/{public,admin,webhooks}.js`.
- `lib/settings.js`: every owner setting with its validator. A new setting goes here first.
- `lib/pricing.js`: server-side cart pricing (the only source of truth for money).
- `lib/hours.js`: pickup slots in restaurant local time (minutes since midnight).
- `public/index.html` + `public/js/app.js`: public site. `public/js/i18n.js`: ALL customer-facing text in EN + ES.
- `public/admin/` + `public/js/admin.js`: kitchen board + owner admin (English only).
- `functions/index.js`: injects schema.org JSON-LD into the home page from the DB.

## Rules (tests enforce most of these)
1. Run `npm run check` after every change. `npm run deploy` refuses to ship if tests fail.
2. **Money**: integers in cents only. Never trust a price/total from the browser.
3. **XSS**: browser code builds DOM with `el()` / `textContent`. Never use `innerHTML`, `insertAdjacentHTML`, `eval`. No inline `<script>`, `style=""` or `onclick=""` (the CSP blocks them).
4. **SQL**: always `prepare('... ?').bind(...)`. Never interpolate values.
5. **Validation**: every request field goes through `lib/validate.js` helpers. Unknown settings are rejected.
6. **Auth**: admin handlers call `guard(ctx, OWNER|ANY)`. State-changing routes require same-origin + JSON.
7. **i18n**: any new customer text needs a key in BOTH `en` and `es` in `public/js/i18n.js`.
8. **Secrets** only via `wrangler pages secret put` / `.dev.vars`. Never in code or config.
9. New features that need setup (API keys, accounts) must be **off by default** and degrade gracefully when not configured, like payments/email/Turnstile do.
10. Keep it free: don't add paid services (SMS etc.) without the user explicitly agreeing.

## Common requests → where to change
| Request | Change |
|---|---|
| Change price / add item / sold out / hours | Owner does it in /admin/. No code change. |
| New menu section with special behavior | `config/business.json` (new installs) + admin, or a migration for live data |
| New setting/toggle | `lib/settings.js` → admin UI in `renderSettingsTab` → use it |
| New page section (e.g. catering, reviews) | `public/index.html` + strings in `i18n.js` + styles in `site.css` |
| New API endpoint | handler in `lib/routes/*`, line in `lib/router.js`, test in `tests/` |
| New DB column/table | new `migrations/000N_*.sql` + update `lib/db.js` row mappers |
| Re-skin for another restaurant | see "New client" below |

## Ideas the user may ask for (not built yet)
Loyalty punch card (phone-based), catering request form, Google reviews section,
daily specials / "Raspa season" banner with schedule, gift cards (via Square),
Spanish admin panel, printer tickets (browser print CSS), SMS alerts (costs money,
so ask first), delivery (DoorDash Drive, costs money).

## New client (reuse for another business)
Run **/new-client** in Claude Code from this folder (skill: `.claude/skills/new-client/SKILL.md`).
It asks for the business type + current website, scaffolds `clients/<slug>/`
with `npm run new-client`, researches the business, fills everything in, tests it,
and writes TO-CONFIRM.md, SALES-NOTES.md and PITCH-SCRIPT.md.
The repo root stays the YUM-YUM site and the reference template. Each client lives only in `clients/<slug>/`, deployed by `.github/workflows/deploy.yml` on push.
