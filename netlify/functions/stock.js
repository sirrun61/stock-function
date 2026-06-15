const Stripe = require('stripe');

exports.handler = async () => {
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
  const product = await stripe.products.retrieve('prod_UfYwYthT2xP8GU');
  
  // Stockify stores remaining stock here — confirm the exact key in your Stripe dashboard
  const stock = product.metadata.stock_count ?? product.metadata.inventory ?? '?';

  return {
    statusCode: 200,
    headers: { 'Access-Control-Allow-Origin': '*' },
    body: JSON.stringify({ stock: parseInt(stock) })
  };
};