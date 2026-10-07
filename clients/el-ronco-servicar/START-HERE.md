# START HERE: YUM-YUM website + online ordering

Everything runs on **Cloudflare's free plan**: hosting, database and server code.
No credit card is needed. Total cost: **$0/month**.

| What | Free limit | YUM-YUM's likely use |
|---|---|---|
| Website hosting (Cloudflare Pages) | Unlimited visitors | ✅ |
| Server code (Functions) | 100,000 requests/day | ~2–5k/day |
| Database (D1) | 5 GB, 5M reads/day | Tiny |
| Order emails (Resend, optional) | 3,000 emails/month | ~1 per order |

---

## 1. See it on your computer (5 min)

You need Node.js (already installed on this Mac).

```bash
cd ~/Desktop/ai-website
npm install                         # first time only
npm run db:local                    # creates a test database with the menu
npm run set-password -- owner       # pick an owner password (10+ characters)
npm run set-password -- staff       # pick a kitchen/staff password
npm run dev
```

Open:
- **http://localhost:8788**: the website (try placing an order)
- **http://localhost:8788/admin/**: kitchen board + owner admin

Press `Ctrl+C` in the terminal to stop.

## 2. Put the demo online (10 min)

1. Make a free account at **https://dash.cloudflare.com/sign-up**.
2. Run:
   ```bash
   npm run setup
   ```
   A browser window opens: click **Allow**. The script creates the database,
   loads the menu, and deploys. When it's done you get a link like
   **https://yumyumrgv.pages.dev**.
3. Set the live passwords:
   ```bash
   npm run set-password -- owner --remote
   npm run set-password -- staff --remote
   ```

> If the name `yumyumrgv` is taken on Cloudflare, change `name = "yumyumrgv"` in
> `wrangler.toml` to something else (e.g. `yumyumrgv-demo`) and run `npm run setup` again.

## 3. Every update after that

```bash
npm run deploy
```
This **runs all safety tests first**. If any test fails, nothing is deployed and
the live site stays as it was.

## 4. Put it on yumyumrgv.com (when the owner says yes)

1. Cloudflare dashboard → **Workers & Pages** → your project → **Custom domains** → **Set up a domain** → `yumyumrgv.com` (and `www.yumyumrgv.com`).
2. Cloudflare shows DNS records to add. The owner (or you, with their login) adds
   them where the domain is registered (Squarespace Domains → DNS settings).
3. When the domain works, the owner can cancel the Squarespace website plan
   (**keep the domain registration** so the domain itself doesn't expire).

## 5. Set up the kitchen tablet

1. On the counter tablet/phone, open `https://<your-site>/admin/` and sign in with the **staff** password.
2. Tap **🔔 Turn on order alerts**. It chimes for every new order and keeps the screen on.
3. Add it to the home screen (Share → Add to Home Screen) so it opens like an app.
4. Leave the tablet plugged in, with volume up.

Staff can: move orders New → Preparing → Ready → Picked up, mark items **sold out**,
**pause** online orders when slammed, and mark pay-at-pickup orders paid.
Only the **owner** password can change prices, menu, hours and settings.

---

## ⚡ Automatic mode: sign in, paste a link, get a live site

Once set up, building a new client is:
1. Go to **https://claude.ai/code** (laptop or phone) and sign in.
2. Pick the repo **e-103/business-website-creator**.
3. Type: `/new-client https://their-website.com`
4. Answer the questions (business type, your connection to them).
5. Claude researches, builds, tests, and pushes `clients/<name>/`. **GitHub deploys it
   by itself**, and the link shows up under the repo's **Actions** tab:
   `https://<name>.pages.dev` (kitchen screen at `/admin/`).

### One-time setup (about 15 min)

**A. Connect Claude to GitHub:** at claude.ai/code, follow the prompt to install the
Claude GitHub app and give it access to `business-website-creator`. In the cloud
environment's settings, allow **full network access** so it can read the business's
website and download their photos.

**B. Create a Cloudflare API token** (free account):
1. dash.cloudflare.com → top-right profile → **My Profile → API Tokens → Create Token → Create Custom Token**.
2. Permissions: **Account → Cloudflare Pages → Edit** and **Account → D1 → Edit**.
3. Create, then copy the token. You'll only see it once.
4. Copy your **Account ID**: Workers & Pages overview page, right side.

**C. Add 4 secrets to GitHub:** repo → **Settings → Secrets and variables → Actions → New repository secret**:

| Name | Value |
|---|---|
| `CLOUDFLARE_API_TOKEN` | the token from B |
| `CLOUDFLARE_ACCOUNT_ID` | the Account ID from B |
| `DEMO_OWNER_PASSWORD` | owner password for demo sites (10+ characters) |
| `DEMO_STAFF_PASSWORD` | a *different* staff password (10+ characters) |

Demo passwords are only set the first time a site deploys. When a business buys,
change both in that site's `/admin/` → Settings → Passwords.

**Re-deploy any site by hand:** repo → **Actions → Deploy site → Run workflow** → type
`clients/<name>` (or `.` for YUM-YUM).

Costs: GitHub Actions is free for private repos (2,000 minutes/month; one deploy is about 2 min),
and Cloudflare is free. claude.ai/code uses your existing Claude plan.

---

## Optional add-ons (all free to set up)

Each one is off until you add its secret key, and the site works fine without them.
Set a secret on the live site with:
```bash
npx wrangler pages secret put SECRET_NAME
```
then run `npm run deploy`.

### Email copy of every order (Resend)
1. Sign up free at https://resend.com → **API Keys** → create one.
2. `npx wrangler pages secret put RESEND_API_KEY`
3. Admin → Settings → "Email a copy of each new order to" → owner's email.

Until a domain is verified in Resend, emails only go to the address you signed up
to Resend with. Once yumyumrgv.com is connected, verify it in Resend and set
`EMAIL_FROM` (e.g. `YUM-YUM Orders <orders@yumyumrgv.com>`).

### Turn on card payments (the OWNER decides)
Pay-at-pickup works with zero setup. If the owner wants customers to pay online,
**they** create the account (the money goes to them). Both cost nothing up front; they
take ~2.9% + 30¢ per card sale.

**Stripe**
1. Owner creates an account at https://stripe.com.
2. Developers → API keys → copy the **Secret key** → `npx wrangler pages secret put STRIPE_SECRET_KEY`
3. Developers → Webhooks → Add endpoint → URL `https://<your-site>/api/webhooks/stripe`,
   events: `checkout.session.completed`, `checkout.session.expired`,
   `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`.
   Copy the **Signing secret** → `npx wrangler pages secret put STRIPE_WEBHOOK_SECRET`
4. `npm run deploy` → Admin → Settings → check "Allow Pay now by card" → provider **Stripe** → Save.

**Square** (good if they already use a Square register)
1. https://developer.squareup.com → create an app → **Production** tab.
2. Secrets: `SQUARE_ACCESS_TOKEN`, `SQUARE_LOCATION_ID`, `SQUARE_ENV` = `production`.
3. Webhooks → add subscription URL `https://<your-site>/api/webhooks/square`, event `payment.updated`.
   Secrets: `SQUARE_WEBHOOK_SIGNATURE_KEY`, and `SQUARE_WEBHOOK_URL` = that exact URL.
4. `npm run deploy` → Admin → Settings → turn on card → provider **Square**.

Test first with **test/sandbox keys**. Card numbers never touch this website:
customers pay on Stripe's/Square's own secure page.

### Bot protection on checkout (Cloudflare Turnstile)
Only needed if fake orders ever show up. Cloudflare dashboard → Turnstile → add site →
`npx wrangler pages secret put TURNSTILE_SECRET` and put the **site key** in the
`turnstile_site_key` setting (ask Claude to add it).

---

## Security already built in
- Prices are always recalculated on the server, so nobody can change what they pay.
- Passwords are salted and hashed (PBKDF2), login is rate-limited (8 tries / 15 min).
- Sessions use HttpOnly + SameSite=Strict cookies, and cross-site requests are blocked.
- Strict Content-Security-Policy, no inline scripts, all customer text shown as plain text (no XSS).
- Every database query uses bound parameters (no SQL injection).
- Card payments are only trusted after a **signed** webhook from Stripe/Square.
- Order rate limiting + hidden honeypot field against spam.
- Customer order links use unguessable 192-bit tokens and never show phone/email.
- 42 automated tests run before every deploy.
