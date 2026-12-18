// netlify/functions/webhook.js
// After every paid order, takes the sold quantity off that product's stock in Stripe.
// Works for every product that has a "stock_count" (no list of products to keep up to date).
// Needs STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET in Netlify (both already set).

const Stripe = require('stripe');

exports.handler = async (event) => {
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
  const sig = event.headers['stripe-signature'];

  let stripeEvent;
  try {
    stripeEvent = stripe.webhooks.constructEvent(event.body, sig, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    return { statusCode: 400, body: `Webhook error: ${err.message}` };
  }

  if (stripeEvent.type === 'checkout.session.completed' && stripeEvent.data.object.payment_status === 'paid') {
    const session = stripeEvent.data.object;
    const lineItems = await stripe.checkout.sessions.listLineItems(session.id, { expand: ['data.price'] });

    for (const item of lineItems.data) {
      const productId = typeof item.price.product === 'string' ? item.price.product : item.price.product.id;
      const product = await stripe.products.retrieve(productId);
      if (product.metadata.stock_count === undefined) continue; // this product doesn't track stock
      const current = parseInt(product.metadata.stock_count, 10) || 0;
      const sold = item.quantity || 1;
      await stripe.products.update(productId, { metadata: { stock_count: String(Math.max(0, current - sold)) } });
    }
  }

  return { statusCode: 200, body: 'ok' };
};
