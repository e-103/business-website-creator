// schema.org structured data so Google can show hours, menu and "Order online".

const DAY_NAMES = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };

function hoursSpec(hours) {
  const out = [];
  for (const [d, list] of Object.entries(hours || {})) {
    for (const [opens, closes] of list || []) {
      out.push({ '@type': 'OpeningHoursSpecification', dayOfWeek: `https://schema.org/${DAY_NAMES[d]}`, opens, closes });
    }
  }
  return out;
}

export function buildJsonLd({ business, locations, menu, origin }) {
  // Use the domain actually serving the page (demo .pages.dev URL or the real domain).
  const base = origin;
  const menuLd = {
    '@type': 'Menu',
    name: `${business.name} Menu`,
    hasMenuSection: menu.categories.map((c) => ({
      '@type': 'MenuSection',
      name: c.name_en,
      hasMenuItem: menu.items.filter((i) => i.category_id === c.id).map((i) => ({
        '@type': 'MenuItem',
        name: i.name_en,
        ...(i.desc_en ? { description: i.desc_en } : {}),
        offers: { '@type': 'Offer', price: (i.price_cents / 100).toFixed(2), priceCurrency: 'USD' },
      })),
    })),
  };

  const graph = locations.map((l) => ({
    '@type': 'Restaurant',
    '@id': `${base}/#${l.id}`,
    name: `${business.name} ${l.name}`,
    url: base,
    image: business.image ? new URL(business.image, base).toString() : undefined,
    logo: business.logo ? new URL(business.logo, base).toString() : undefined,
    telephone: l.phone || undefined,
    priceRange: business.price_range,
    servesCuisine: business.cuisine,
    foundingDate: business.founded ? String(business.founded) : undefined,
    address: {
      '@type': 'PostalAddress',
      streetAddress: l.address,
      addressLocality: l.city,
      addressRegion: l.region,
      postalCode: l.postal_code || undefined,
      addressCountry: 'US',
    },
    geo: l.lat != null && l.lng != null ? { '@type': 'GeoCoordinates', latitude: l.lat, longitude: l.lng } : undefined,
    openingHoursSpecification: hoursSpec(l.hours),
    hasMenu: menuLd,
    acceptsReservations: false,
    sameAs: business.instagram ? [`https://www.instagram.com/${business.instagram}/`] : undefined,
    potentialAction: {
      '@type': 'OrderAction',
      target: { '@type': 'EntryPoint', urlTemplate: `${base}/#order`, actionPlatform: ['https://schema.org/DesktopWebPlatform', 'https://schema.org/MobileWebPlatform'] },
      deliveryMethod: 'https://schema.org/OnSitePickup',
    },
  }));

  return { '@context': 'https://schema.org', '@graph': graph };
}
