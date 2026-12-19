// netlify/functions/create-checkout.js
// Builds a Stripe checkout for ANY product page. It reads the product block
// (<script type="application/json" id="aot-product">) from the LIVE page on agencyofthings.net,
// so the page's HTML is the only place a product's name, price and shipping are set.
// Nothing in here needs changing when you add a product.
//
// Needs the env var STRIPE_SECRET_KEY in Netlify (already set).

const Stripe = require('stripe');
const stripe = Stripe(process.env.STRIPE_SECRET_KEY);

const SITE = 'https://agencyofthings.net';
const ALLOWED_ORIGINS = ['https://agencyofthings.net', 'https://www.agencyofthings.net'];

// Countries for the standard zone ids. A zone in the page can override these with "countries": [...]
const ZONE_COUNTRIES = {
  au: ['AU'],
  nz: ['NZ'],
  row: ['NZ','US','CA','GB','IE','DE','FR','NL','BE','DK','SE','NO','FI','ES','IT','PT','AT','CH','PL','CZ','JP','SG','HK','KR','AE','ZA','MX','BR'],
};

const cors = (event) => {
  const origin = event.headers.origin || event.headers.Origin || '';
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : SITE,
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
};
const reply = (event, status, body) => ({ statusCode: status, headers: cors(event), body: JSON.stringify(body) });

// Read the product block from the live product page.
async function loadProduct(page) {
  // only pages on our own site, with or without ".html": "/spaghetti", "/spaghetti.html", "/things/spaghetti/"
  if (typeof page !== 'string' || !/^\/[A-Za-z0-9_\-\/.]*$/.test(page) || page.includes('..') || page.includes('//')) throw new Error('Unknown product page');
  const url = SITE + page;
  const res = await fetch(url, { headers: { 'Cache-Control': 'no-cache' } });
  if (!res.ok) throw new Error('Product page not found');
  const html = await res.text();
  const m = html.match(/<script[^>]*id=["']aot-product["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!m) throw new Error('No product block on that page');
  const p = JSON.parse(m[1]);
  p.pageUrl = url;
  return p;
}

// Keep exactly one Stripe product per Thing, so Stripe's reports group sales properly.
async function ensureStripeProduct(p) {
  const id = p.stripeProductId || ('aot_' + p.id);
  const image = p.image ? new URL(p.image, p.pageUrl).href : undefined;
  let prod;
  try {
    prod = await stripe.products.retrieve(id);
  } catch (e) {
    if (e.statusCode !== 404) throw e;
    // first sale of a new product: create it, with its starting stock
    prod = await stripe.products.create({
      id, name: p.name, images: image ? [image] : [],
      metadata: { aot_id: p.id, ...(Number.isFinite(+p.startingStock) ? { stock_count: String(+p.startingStock) } : {}) },
    });
  }
  // keep the name and photo in step with the page
  if (prod.name !== p.name || (image && !(prod.images || []).includes(image))) {
    prod = await stripe.products.update(id, { name: p.name, ...(image ? { images: [image] } : {}) });
  }
  return prod;
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: cors(event) };
  if (event.httpMethod !== 'POST') return reply(event, 405, { error: 'Method not allowed' });

  try {
    const { page, product, quantity, zone } = JSON.parse(event.body || '{}');
    const p = await loadProduct(page);
    if (product && product !== p.id) return reply(event, 400, { error: 'This product has changed. Go back and try again.' });

    const z = (p.zones || []).find(x => x.id === zone);
    const qty = Math.floor(Number(quantity));
    const maxQty = Number(p.maxPerOrder) || 10;
    const unit = Math.round(Number(p.unitPrice) * 100);
    // shipping: first item at the zone price, each extra item adds extraPerItem
    const ship = z ? Math.round((Number(z.shipping) + Math.max(0, qty - 1) * (Number(z.extraPerItem) || 0)) * 100) : NaN;
    const countries = z && (z.countries || ZONE_COUNTRIES[z.id]);
    if (!z || !countries || !(qty >= 1 && qty <= maxQty) || !(unit > 0) || !(ship >= 0)) {
      return reply(event, 400, { error: 'Something in this order isn’t right. Go back and try again.' });
    }

    const prod = await ensureStripeProduct(p);
    const stock = prod.metadata && prod.metadata.stock_count !== undefined ? parseInt(prod.metadata.stock_count, 10) : null;
    if (stock !== null && !isNaN(stock) && qty > stock) {
      return reply(event, 409, { error: stock <= 0 ? 'Sorry, this one just sold out.' : `Only ${stock} left. Go back and pick fewer.` });
    }

    const currency = (p.currency || 'AUD').toLowerCase();
    const days = String(z.days || '').match(/\d+/g);
    const tags = { aot_id: p.id, zone: z.id, quantity: String(qty), page };

    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      ui_mode: 'elements', // the checkout page builds the form from Stripe's secure fields
      line_items: [{
        quantity: qty,
        price_data: { currency, unit_amount: unit, product: prod.id },
      }],
      shipping_address_collection: { allowed_countries: countries },
      shipping_options: [{
        shipping_rate_data: {
          type: 'fixed_amount',
          display_name: ship === 0 ? `Free shipping to ${z.label}` : `Shipping to ${z.label}`,
          fixed_amount: { amount: ship, currency },
          ...(days && days.length ? { delivery_estimate: {
            minimum: { unit: 'business_day', value: +days[0] },
            maximum: { unit: 'business_day', value: +(days[1] || days[0]) },
          } } : {}),
        },
      }],
      metadata: tags,
      payment_intent_data: { metadata: tags, description: `${qty} × ${p.name} → ${z.label}` },
      return_url: `${SITE}/checkout.html?paid=1`, // only used when a bank needs to confirm a payment
    });

    return reply(event, 200, { clientSecret: session.client_secret });
  } catch (err) {
    console.error(err);
    if (/Unknown product page|Product page not found|No product block/.test(err.message)) return reply(event, 400, { error: 'This product can’t be found. Go back and try again.' });
    if (err instanceof SyntaxError) return reply(event, 500, { error: 'This product’s settings have a typo.' });
    return reply(event, 500, { error: 'Checkout failed' });
  }
};
