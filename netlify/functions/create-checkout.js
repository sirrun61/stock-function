// netlify/functions/create-checkout.js
// Creates a Stripe Checkout page with the quantity and shipping zone chosen on the product page.
// Prices live HERE (not in the page), so nobody can change them in their browser.
//
// Needs: npm install stripe   and the env var STRIPE_SECRET_KEY set in Netlify.

const Stripe = require('stripe');
const stripe = Stripe(process.env.STRIPE_SECRET_KEY);

// ---- PRODUCTS: one entry per Thing you sell. Amounts are in cents. ----
const PRODUCTS = {
  swearbook: {
    name: 'My First F*%&£! Swear Words',
    currency: 'aud',
    unitAmount: 2000,            // A$20.00
    maxPerOrder: 10,
    image: 'https://agencyofthings.net/swearbook/Childrens_Book_05.jpg',
  },
};

// ---- SHIPPING ZONES: must match the zone ids in the page's PRODUCT config. ----
const ROW = ['US','CA','GB','IE','DE','FR','NL','BE','DK','SE','NO','FI','ES','IT','PT','AT','CH','PL','CZ','JP','SG','HK','KR','AE','ZA','MX','BR'];
const ZONES = {
  au:  { label: 'Australia',     amount: 0,    countries: ['AU'], days: [2, 7] },
  nz:  { label: 'New Zealand',   amount: 1000, countries: ['NZ'], days: [5, 10] },
  row: { label: 'Rest of world', amount: 1800, countries: ROW,    days: [7, 20] },
};

const SITE = 'https://agencyofthings.net';
const CORS = {
  'Access-Control-Allow-Origin': SITE,
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: CORS };
  if (event.httpMethod !== 'POST') return { statusCode: 405, headers: CORS, body: 'Method not allowed' };

  try {
    const { product = 'swearbook', quantity, zone } = JSON.parse(event.body || '{}');
    const p = PRODUCTS[product];
    const z = ZONES[zone];
    const qty = Math.floor(Number(quantity));
    if (!p || !z || !(qty >= 1 && qty <= p.maxPerOrder)) {
      return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'Bad order' }) };
    }

    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      // Elements: the product page builds its own two-column checkout from Stripe's secure fields.
      ui_mode: 'elements',
      return_url: `${SITE}/checkout.html?paid=1`,  // only used when a payment needs a bank redirect
      line_items: [{
        quantity: qty,
        price_data: {
          currency: p.currency,
          unit_amount: p.unitAmount,
          product_data: { name: p.name, images: [p.image] },
        },
      }],
      // Shipping is shown and charged on the Stripe page, and the address is locked to the chosen zone.
      shipping_address_collection: { allowed_countries: z.countries },
      shipping_options: [{
        shipping_rate_data: {
          type: 'fixed_amount',
          display_name: z.amount === 0 ? `Free shipping to ${z.label}` : `Shipping to ${z.label}`,
          fixed_amount: { amount: z.amount, currency: p.currency },
          delivery_estimate: {
            minimum: { unit: 'business_day', value: z.days[0] },
            maximum: { unit: 'business_day', value: z.days[1] },
          },
        },
      }],
      metadata: { product, zone, quantity: String(qty) },
    });

    return { statusCode: 200, headers: CORS, body: JSON.stringify({ clientSecret: session.client_secret }) };
  } catch (err) {
    console.error(err);
    return { statusCode: 500, headers: CORS, body: JSON.stringify({ error: 'Checkout failed' }) };
  }
};
