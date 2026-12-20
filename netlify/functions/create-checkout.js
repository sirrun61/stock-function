// netlify/functions/create-checkout.js
// Builds ONE Stripe checkout for everything in the basket, from any number of product pages. It reads the product block
// (<script type="application/json" id="aot-product">) from the LIVE page on agencyofthings.net,
// so the page's HTML is the only place a product's name, price and shipping are set.
// Nothing in here needs changing when you add a product.
// Shipping: each product's own shipping for the chosen zone, added up.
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
  if (typeof page !== 'string' || !/^\/[A-Za-z0-9_\-\/.]*$/.test(page) || page.includes('..') || page.includes('//')) throw new Error(`Unknown product page: ${String(page).slice(0, 80)}`);
  const url = SITE + page;
  const res = await fetch(url, { headers: { 'Cache-Control': 'no-cache' } });
  if (!res.ok) throw new Error(`Product page not found: ${url} gave ${res.status}`);
  const html = await res.text();
  const m = html.match(/<script[^>]*id=["']aot-product["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!m) throw new Error(`No product block on ${url}`);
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

const MAX_LINES = 20; // different products in one order
const VERSION = 'basket-4'; // open this function's address in a browser to see which version is live

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: cors(event) };
  if (event.httpMethod === 'GET') return reply(event, 200, { ok: true, version: VERSION, stripeKey: !!process.env.STRIPE_SECRET_KEY });
  if (event.httpMethod !== 'POST') return reply(event, 405, { error: 'Method not allowed' });

  try {
    const req = JSON.parse(event.body || '{}');
    // basket: { zone, items: [{ page, product, quantity }] }. The old single-product format still works.
    const raw = Array.isArray(req.items) ? req.items : [{ page: req.page, product: req.product, quantity: req.quantity }];
    const zone = req.zone;
    if (!raw.length || raw.length > MAX_LINES) return reply(event, 400, { error: 'Your basket looks empty. Go back and try again.' });

    // same page twice: add the quantities together
    const byPage = new Map();
    for (const it of raw) {
      const q = Math.floor(Number(it && it.quantity));
      if (!(q >= 1)) return reply(event, 400, { error: 'Something in your basket isn’t right. Go back and try again.' });
      const key = String(it.page || '');
      const prev = byPage.get(key);
      byPage.set(key, { page: it.page, product: it.product, qty: (prev ? prev.qty : 0) + q });
    }
    const wanted = [...byPage.values()];
    const products = await Promise.all(wanted.map(w => loadProduct(w.page)));

    const lines = [];
    let ship = 0, countries = null, currency = null, label = '', lo = Infinity, hi = 0;
    for (let i = 0; i < wanted.length; i++) {
      const w = wanted[i], p = products[i];
      if (w.product && w.product !== p.id) return reply(event, 400, { error: `${p.name} has changed. Go back to the basket and try again.` });
      const z = (p.zones || []).find(x => x.id === zone);
      const maxQty = Number(p.maxPerOrder) || 10;
      const unit = Math.round(Number(p.unitPrice) * 100);
      const c = z && (z.countries || ZONE_COUNTRIES[z.id]);
      if (!z || !c) return reply(event, 400, { error: `${p.name} can’t ship there. Pick another country in the basket.` });
      if (!(w.qty <= maxQty)) return reply(event, 400, { error: `You can get up to ${maxQty} of ${p.name} in one order.` });
      if (!(unit > 0)) return reply(event, 500, { error: `${p.name} has no price set.` });
      const cur = (p.currency || 'AUD').toLowerCase();
      if (currency && cur !== currency) return reply(event, 400, { error: 'These Things can’t be bought together. Check them out one at a time.' });
      currency = cur;
      // this product's shipping: first one at the zone price, each extra adds extraPerItem
      const s = Math.round((Number(z.shipping) + Math.max(0, w.qty - 1) * (Number(z.extraPerItem) || 0)) * 100);
      if (!(s >= 0)) return reply(event, 500, { error: `${p.name} has a shipping typo.` });
      ship += s;
      countries = countries ? countries.filter(x => c.includes(x)) : [...c]; // countries every product can go to
      label = label || z.label;
      const d = String(z.days || '').match(/\d+/g);
      if (d) { lo = Math.min(lo, +d[0]); hi = Math.max(hi, +(d[1] || d[0])); }
      lines.push({ p, w, unit });
    }
    if (!countries.length) return reply(event, 400, { error: 'These Things can’t ship to the same place. Check them out one at a time.' });

    // Stripe products and stock, one product at a time
    for (const l of lines) {
      l.prod = await ensureStripeProduct(l.p);
      const stock = l.prod.metadata && l.prod.metadata.stock_count !== undefined ? parseInt(l.prod.metadata.stock_count, 10) : null;
      if (stock !== null && !isNaN(stock) && l.w.qty > stock) {
        return reply(event, 409, { error: stock <= 0 ? `Sorry, ${l.p.name} just sold out. Remove it from the basket to carry on.` : `Only ${stock} of ${l.p.name} left. Lower the number in the basket.` });
      }
    }

    const summary = lines.map(l => `${l.w.qty} × ${l.p.name}`).join(', ');
    const clip = (v, n) => (v.length > n ? v.slice(0, n - 1) + '…' : v);
    const tags = {
      zone,
      items: clip(lines.map(l => `${l.p.id}:${l.w.qty}`).join(','), 500),
      pages: clip(lines.map(l => l.w.page).join(','), 500),
    };

    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      ui_mode: 'elements', // the checkout page builds the form from Stripe's secure fields
      adaptive_pricing: { enabled: true }, // overseas customers can pay in their own currency; you're still paid in AUD
      line_items: lines.map(l => ({ quantity: l.w.qty, price_data: { currency, unit_amount: l.unit, product: l.prod.id } })),
      shipping_address_collection: { allowed_countries: countries },
      shipping_options: [{
        shipping_rate_data: {
          type: 'fixed_amount',
          display_name: ship === 0 ? `Free shipping to ${label}` : `Shipping to ${label}`,
          fixed_amount: { amount: ship, currency },
          ...(hi ? { delivery_estimate: {
            minimum: { unit: 'business_day', value: lo },
            maximum: { unit: 'business_day', value: hi },
          } } : {}),
        },
      }],
      metadata: tags,
      payment_intent_data: { metadata: tags, description: clip(`${summary} → ${label}`, 1000) },
      return_url: `${SITE}/checkout.html?paid=1`, // only used when a bank needs to confirm a payment
    });

    return reply(event, 200, { clientSecret: session.client_secret });
  } catch (err) {
    console.error(err);
    if (/Unknown product page|Product page not found|No product block/.test(err.message)) return reply(event, 400, { error: `Something in your basket can’t be found any more. Remove it and try again. [${err.message}]` });
    if (err instanceof SyntaxError) return reply(event, 500, { error: 'A product’s settings have a typo.' });
    return reply(event, 500, { error: 'Checkout failed' });
  }
};
