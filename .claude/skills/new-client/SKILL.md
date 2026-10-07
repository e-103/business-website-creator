---
name: new-client
description: Build a complete website + online ordering system for a new local food business from this template. Asks for the business type and current website, researches the business, fills in the menu/hours/locations/photos, adapts the copy (EN + ES), tests it, and writes an owner checklist and a personal pitch script. Use when the user says "new client", "build a site for <business>", or runs /new-client.
---

# New client: automated site builder

You are turning this template (the YUM-YUM site at the repo root, which is the
reference example) into a finished site for a NEW local food business. The new site
goes in its own folder, `clients/<slug>/`, via `scripts/new-client.mjs`.

This may run on the user's laptop OR in a claude.ai/code cloud session (repo
`e-103/business-website-creator`). In the cloud, finishing = commit + push; GitHub
Actions (`.github/workflows/deploy.yml`) then deploys the client automatically.

**Fast path:** if the user's message already contains a link, treat it as the
"current website" answer and skip that question.

The user is a student software developer who builds these sites for local businesses
and pitches them in person. Everything must stay **free to run** (Cloudflare free
plan) and **safe** (follow every rule in CLAUDE.md; tests enforce most of them).

## Step 1: Intake (ask ONE question at a time)

1. **Business type**: use AskUserQuestion with these options (Other is automatic):
   - Restaurant / taquería
   - Snack shop / antojitos / raspa stand
   - Food truck
   - Bakery, café, boba or desserts

   Map the answer to a `--type` value: `restaurant`, `taqueria`, `snack`, `food-truck`,
   `bakery`, `cafe`, `dessert`. If it is **not a food business** (salon, auto shop…),
   stop and explain this template is built for food ordering; offer to plan a
   booking/info-site variant instead.
2. **Current website**: ask in plain text: "What's their current website? Paste
   the link. If they don't have one, paste their Instagram, Facebook or Google Maps link."
3. **Business name and city**: only if the website didn't make them obvious.
4. **Personal connection** (for the pitch): "What's your personal connection to
   this business or town? (e.g. grew up nearby, went to school there, a regular customer)"

Don't ask anything else up front. Defaults: pay at pickup on, card payments off
(owner's choice later), pickup only, English + Spanish.

## Step 2: Create the folder

```bash
npm run new-client --silent -- --name "<Name>" --type <type> --url "<url>" --city "<City, ST>" --yes
```
Creates `clients/<slug>/` with a blank menu and a `CLIENT-INTAKE.json`.
Do ALL remaining work inside that folder. Never edit the template's own files
(repo root) for a client.

## Step 3: Research like an expert

Collect, with sources:
- **Every page** of the current site (WebFetch, plus `curl` for raw HTML to find
  image URLs and the platform). Look for menu pages, PDFs and **photos of printed
  menus/signs** (download full size and READ them; printed menus are often more
  current than the website, and that's how YUM-YUM's real prices and phone numbers were found).
- **Google Maps / Yelp / Facebook / Instagram** via WebSearch: hours, phone,
  exact address, rating, owner story, signature items.
- Menu: categories, items, prices (in cents), descriptions, sizes, meat choices,
  extras, combos. Note whether the menu says **tax included**.
- Story: founding year, family, origin, awards. Use **only verifiable facts**.
  Never invent awards, quotes, reviews or history.
- Problems with their current site (broken links, missing hours/phone, outdated
  info, no ordering, English-only, no mobile layout). These go in the sales notes.

If sources disagree, use the most current/official one and log every difference in
TO-CONFIRM.md. If something important can't be found (e.g. prices), ask the user ONE
question; otherwise use a clearly marked placeholder (`"placeholder": true`).

## Step 4: Fill in the site

1. **`config/business.json`**: business info, theme colors (sample them from
   the logo/signage/printed menu; keep text contrast readable), locations with hours
   (`"mon": [["10:00","21:00"]]`, closed = `[]`), modifier groups, categories, items.
   IDs are lowercase slugs. Spanish names/descriptions for everything (keep
   dish names that are already Spanish).
   - Set `tax_mode` to `"included"` only if their menu says so; otherwise `"added"`.
   - Mark 3–6 best sellers `"featured": true`.
2. **Images**: download their best photos + logo into `public/images/` as
   `.webp`, max 1000px (use Python PIL if available; otherwise `sips`). Make
   favicons `icon-32.png`, `icon-180.png`, `icon-192.png`, `icon-512.png` and a
   1200×630 `og.jpg`. Delete `logo.svg` if a real logo exists and update the config.
   Tell the user in the report that photos came from the business's own site/social
   and they should confirm permission with the owner.
3. **Copy**: replace every YUM-YUM-specific piece:
   - `public/index.html`: title, meta description (city + signature food +
     "order online"), og tags, brand, hero image/alt text, perks, award badge
     (**remove it** if there's no real award), story section, Instagram/social
     links and photos, footer.
   - `public/js/i18n.js`: hero/badge/perk/story/footer strings in **both** `en` and `es`.
   - Brand name in `order.html`, `admin/index.html`, `404.html`, `manifest.webmanifest`, `theme-color`.
   - `grep -ri "yum" public/ config/` must return nothing when you're done.
4. **Type-specific setup**:
   - *Taquería / restaurant*: meat choice as a required single group; shared extras group.
   - *Snack / raspa stand*: sizes as a required single group; flavors as multi with
     `max_select`; toppings (chamoy, tajín…) as extras.
   - *Food truck*: usually one location; tell the owner to use the website banner
     (Settings → announcement) to post today's spot. Pause button for sell-outs.
   - *Bakery*: items by the piece/dozen (dozen = separate item or size group).
     Ordering is same-day only; if they need next-day/custom orders, tell the user
     it's a planned add-on (don't build it unasked).
   - *Café / boba*: size group (single, required), milk/sweetness/ice groups, add-on shots/toppings.

## Step 5: Verify (don't skip)

```bash
npm install && npm run check            # build + all tests must pass
npm run db:local && npm run dev         # run_in_background
```
Then:
- Place a test order with curl (`POST /api/orders`) and confirm prices and options.
- If Google Chrome is available (it usually is on the laptop, often not in the cloud),
  screenshot with headless Chrome at desktop (1280 wide) and phone width. Headless
  Chrome's minimum width is 500px, so for true 390px use the DevTools protocol
  (`Emulation.setDeviceMetricsOverride`). Look at the screenshots: fix overflow,
  broken images, contrast, leftover template text.
- Check `document.documentElement.scrollWidth === innerWidth` at phone width.
- Stop the dev server, then clear test orders and passwords from the local DB.

## Step 6: Deliverables in the client folder

- **TO-CONFIRM.md**: owner checklist (placeholders, website-vs-menu differences,
  missing info, photo permission).
- **SALES-NOTES.md**: their current site's problems (specific, verified), what
  they get, and talking points (commission savings vs delivery apps, years in business, bilingual).
- **PITCH-SCRIPT.md**: a spoken script for the owner, written as the user, using
  the **Pitch template** below. Include an English and a Spanish version.
- Update `CLIENT-INTAKE.json` → `"status": "built: ready for demo deploy"`.

## Step 7: Save + put online

1. Make sure no secrets or `node_modules`/`.wrangler`/`build` are staged (`.gitignore` covers them).
2. `git add clients/<slug>` → commit "Add <Business Name> site" → push the current branch.
3. That push triggers **GitHub Actions → Deploy site**, which tests and deploys to
   `https://<slug>.pages.dev` (if the repo's Cloudflare secrets are set). Never run
   `wrangler` deploy commands yourself, and never ask for or handle Cloudflare tokens.

## Step 8: Report

Tell the user: what was found and fixed, every placeholder/assumption, test results
(actual numbers), and where to see it:
- Live demo: `https://<slug>.pages.dev` (check the run under the repo's **Actions** tab;
  if it says secrets aren't set, point them to START-HERE.md → "Automatic deploys").
- Kitchen/admin: `https://<slug>.pages.dev/admin/` (demo passwords = the
  DEMO_OWNER_PASSWORD / DEMO_STAFF_PASSWORD secrets).
- Files to read before pitching: `clients/<slug>/PITCH-SCRIPT.md`, `TO-CONFIRM.md`.

## Pitch template

Fill the brackets from the intake and research. Keep it under ~90 seconds spoken,
warm and specific, with no hype and no made-up numbers.

1. **Who I am**: "Hi, I'm Emiliano Luna. I'm a computer science and software
   engineering major at St. Edward's University in Austin." + the personal
   connection from the intake (he's from Mission, TX; went to Mission High School).
2. **Why them**: one genuine, specific compliment (years in business, a signature item).
3. **The problem (gently)**: 2–3 verified issues with the current site.
4. **What I built**: "I already built a working version. Can I show you on my phone?"
   Demo: order → kitchen screen chimes → status says ready.
5. **The value**: no delivery-app commission on pickup orders, $0/month hosting,
   they control the menu from their phone, English + Spanish.
6. **The ask**: "[price/offer]". Leave a placeholder; the user sets pricing.
7. **Easy objections**: "I'm not techy" / "We're busy" / "We already use DoorDash" / "What if it breaks?"
