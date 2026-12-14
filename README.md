# Restaurant website and online ordering

A bilingual (English and Spanish) website with online pickup ordering that I built for YUM-YUM, a family-owned restaurant with locations in Mission and Alton, Texas. It runs on Cloudflare's free plan: static pages on Cloudflare Pages, a serverless API on Pages Functions, and a D1 (SQLite) database. Hosting costs $0 a month.

The same code works as a template. A script and a Claude Code skill reuse it to build sites for other local businesses (see [Reusing it for other businesses](#reusing-it-for-other-businesses)).

**Status:** deployed on Cloudflare as a working demo. The restaurant isn't using it for real orders yet.

**Security logging, monitoring and incident response** for this site are documented in a separate repo: [website-security-monitoring](https://github.com/e-103/website-security-monitoring).

## What it does

- Customers read the menu in English or Spanish and order ahead for pickup at either location.
- A kitchen tablet chimes on every new order, and staff move each order from New to Preparing to Ready to Picked up.
- Customers get a private order-status link that changes to "Ready for pickup" when the food is done.
- The owner changes prices, menu items, hours and settings from an admin panel, with no code changes.
- Staff can mark items sold out or pause online orders at a location when the kitchen is slammed.
- Card payments through the owner's own Stripe or Square account are optional and off by default. Pay at pickup works with no setup.

## Security controls

| Control | How it works | Code |
|---|---|---|
| Server-side pricing | The browser sends item IDs and quantities only. The server looks up every price, so editing the page can't change what a customer pays | `lib/pricing.js` |
| Password storage | PBKDF2-SHA256, 100,000 iterations, random salt per password | `lib/security.js` |
| Brute-force protection | Sign-in is limited to 8 tries per 15 minutes per IP address | `lib/routes/admin.js` |
| Sessions | Random token in an `HttpOnly`, `Secure`, `SameSite=Strict` cookie. The database stores only its SHA-256 hash | `lib/auth.js` |
| Access control | Owner and staff roles, checked on the server for every admin API call | `lib/routes/admin.js` |
| CSRF | Requests that change data must be same-origin and JSON | `lib/http.js` |
| XSS | Strict Content-Security-Policy, no inline scripts, and page text is set with `textContent`, never `innerHTML` | `public/_headers`, `public/js/` |
| SQL injection | Every query uses bound parameters | `lib/db.js`, `lib/routes/` |
| Payment webhooks | Stripe and Square webhooks are trusted only after the signature checks out (HMAC-SHA256, constant-time comparison) | `lib/payments.js` |
| Order links | Each order-status link uses a random 192-bit token and never shows the customer's phone or email | `lib/routes/public.js` |
| Spam orders | Order rate limiting plus a hidden honeypot field that bots fill in | `lib/routes/public.js` |
| Secrets | API keys live only in Cloudflare encrypted secrets, never in code or in the browser | `.dev.vars.example` |
| Security logging | Failed sign-ins, denied requests, rate limiting and forged webhooks are saved to a `security_events` table that the owner reviews in an owner-only Security tab | `lib/securitylog.js`, `migrations/0002_security_events.sql` |

## Tests

49 automated tests (Node's built-in test runner) run before every deploy, and a failing test stops the deploy. Some of the tests check the code itself: a test fails if a file contains something that looks like an API key, if browser code uses `innerHTML` or `eval`, or if a SQL query puts values straight into the string instead of using parameters.

```bash
npm run check   # build + all tests
```

## Run it locally

Needs Node.js. No Cloudflare account is needed to run it on your own computer.

```bash
npm install
npm run db:local                 # local test database with the menu
npm run set-password -- owner    # pick an owner password (10+ characters)
npm run set-password -- staff    # pick a staff password
npm run dev
```

Then open http://localhost:8788 for the website and http://localhost:8788/admin/ for the kitchen board and admin panel.

## Project layout

| Path | What's there |
|---|---|
| `public/` | The website, the admin panel, CSS and browser JavaScript |
| `functions/` | Cloudflare Pages Functions entry points |
| `lib/` | API routes, auth, pricing, validation and security logging |
| `migrations/` | D1 database schema |
| `tests/` | Automated tests |
| `scripts/` | Build, setup, deploy and new-client scripts |
| `config/business.json` | Starting menu, hours, locations and theme colors |

## Reusing it for other businesses

`npm run new-client` copies the template into `clients/<name>/`. The `/new-client` Claude Code skill (`.claude/skills/new-client/`) then fills in that business's menu, hours and photos, runs the tests, and writes an owner checklist. Pushing the new folder triggers a GitHub Actions workflow (`.github/workflows/deploy.yml`) that runs the tests and deploys it to its own Cloudflare Pages site.

## Other docs in this repo

- [START-HERE.md](START-HERE.md): setup and deploy guide written for the owner, in plain language
- [CLAUDE.md](CLAUDE.md): rules for changing the code safely, written for the AI coding assistant (Claude Code) I use on this project
- [TO-CONFIRM.md](TO-CONFIRM.md), [SALES-NOTES.md](SALES-NOTES.md), [PITCH-SCRIPT.md](PITCH-SCRIPT.md): owner checklist and notes for presenting the site to the restaurant

## Stack

JavaScript (no framework) · Cloudflare Pages · Pages Functions · D1 (SQLite) · Wrangler · GitHub Actions · Node test runner

Built by Emiliano Luna, B.S. Computer Science (cybersecurity concentration), St. Edward's University.
