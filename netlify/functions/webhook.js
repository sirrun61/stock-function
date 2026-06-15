const Stripe = require('stripe');

exports.handler = async (event) => {
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
  const sig = event.headers['stripe-signature'];

  let stripeEvent;
  try {
    stripeEvent = stripe.webhooks.constructEvent(
      event.body,
      sig,
      process.env.STRIPE_WEBHOOK_SECRET
    );
  } catch (err) {
    return { statusCode: 400, body: `Webhook error: ${err.message}` };
  }

  if (stripeEvent.type === 'checkout.session.completed') {
    const session = stripeEvent.data.object;
    const lineItems = await stripe.checkout.sessions.listLineItems(session.id);

    for (const item of lineItems.data) {
      const priceId = item.price.id;
      const price = await stripe.prices.retrieve(priceId);
      const productId = price.product;

      if (productId === process.env.STRIPE_PRODUCT_ID) {
        const product = await stripe.products.retrieve(productId);
        const current = parseInt(product.metadata.stock_count) || 0;
        const sold = item.quantity || 1;

        await stripe.products.update(productId, {
          metadata: { stock_count: String(current - sold) }
        });
      }
    }
  }

  return { statusCode: 200, body: 'ok' };
};// JavaScript Document