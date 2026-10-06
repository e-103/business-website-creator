// Home page: serves public/index.html and injects Google-readable structured
// data (schema.org Restaurant + Menu) built from the live database, so hours
// and menu changes made in the admin panel show up in search automatically.
import { getSettings, getLocations, getMenu } from '../lib/db.js';
import { withSecurityHeaders } from '../lib/http.js';
import { buildJsonLd } from '../lib/seo.js';

export async function onRequestGet(context) {
  const page = await context.next();
  const type = page.headers.get('Content-Type') || '';
  if (!type.includes('text/html') || !context.env.DB) return withSecurityHeaders(page);

  let ldJson = '';
  try {
    const db = context.env.DB;
    const [{ business }, locations, menu] = await Promise.all([getSettings(db), getLocations(db), getMenu(db)]);
    const origin = new URL(context.request.url).origin;
    ldJson = JSON.stringify(buildJsonLd({ business, locations, menu, origin })).replace(/</g, '\\u003c');
  } catch (err) {
    console.error('JSON-LD skipped:', err);
    return withSecurityHeaders(page);
  }

  const rewritten = new HTMLRewriter()
    .on('head', {
      element(el) {
        el.append(`<script type="application/ld+json">${ldJson}</script>`, { html: true });
      },
    })
    .transform(page);
  const res = withSecurityHeaders(rewritten);
  res.headers.set('Cache-Control', 'public, max-age=0, must-revalidate');
  return res;
}
