// netlify/functions/stock.js
// Returns the stock count for one product: /stock?product=<Stripe product id>
// The product page asks with its own stripeProductId. With no ?product it falls back to the swear book.
// Stock lives on the Stripe product as metadata "stock_count". No count = { stock: null } = just sell.

const Stripe = require('stripe');
const DEFAULT_PRODUCT = 'prod_UfYwYthT2xP8GU'; // swear book (older pages that don't send ?product)

exports.handler = async (event) => {
  const headers = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
  const id = (event.queryStringParameters && event.queryStringParameters.product) || DEFAULT_PRODUCT;
  if (!/^(prod_|aot_)[A-Za-z0-9_\-]+$/.test(id)) return { statusCode: 400, headers, body: JSON.stringify({ stock: null }) };

  try {
    const product = await stripe.products.retrieve(id);
    const raw = product.metadata.stock_count ?? product.metadata.inventory;
    const stock = raw === undefined ? null : parseInt(raw, 10);
    return { statusCode: 200, headers, body: JSON.stringify({ stock: Number.isNaN(stock) ? null : stock }) };
  } catch (e) {
    // product not created yet (it's created on its first checkout): nothing to count yet
    return { statusCode: 200, headers, body: JSON.stringify({ stock: null }) };
  }
};
