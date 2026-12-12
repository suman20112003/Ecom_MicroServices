const express = require('express');
const Stripe = require('stripe');
const { host, orderUrl, secret, db, user, handleErrors, asyncRoute } = require('./lib/common');

const database = db('payments');
database.exec(`CREATE TABLE IF NOT EXISTS stripe_sessions (
  session_id TEXT PRIMARY KEY, order_id TEXT NOT NULL, user_id TEXT NOT NULL,
  amount INTEGER NOT NULL, currency TEXT NOT NULL, created_at INTEGER NOT NULL
)`);
const app = express();

app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok' });
});
const pending = new Map();
const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;
const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';

function requireStripe() {
  if (!stripe) {
    const error = new Error('Stripe secret key is not configured');
    error.status = 503;
    throw error;
  }
  return stripe;
}

async function getOrder(id) {
  const response = await fetch(`${orderUrl}/internal/orders/${encodeURIComponent(id)}`, { headers: { 'x-internal-secret': secret } });
  if (!response.ok) {
    const error = new Error(response.status === 404 ? 'Order not found' : 'Order service unavailable');
    error.status = response.status === 404 ? 404 : 503;
    throw error;
  }
  return response.json();
}

async function reconcile(sessionId) {
  const mapping = database.prepare('SELECT * FROM stripe_sessions WHERE session_id = ?').get(sessionId);
  if (!mapping) {
    const error = new Error('Unknown checkout session');
    error.status = 404;
    throw error;
  }
  const session = await requireStripe().checkout.sessions.retrieve(sessionId);
  if (session.id !== sessionId || session.mode !== 'payment' || session.payment_status !== 'paid' ||
      session.amount_total !== mapping.amount || session.currency?.toUpperCase() !== mapping.currency ||
      session.client_reference_id !== mapping.order_id || typeof session.payment_intent !== 'string') {
    const error = new Error('Payment is not complete or does not match the order');
    error.status = 400;
    throw error;
  }
  const response = await fetch(`${orderUrl}/internal/orders/${encodeURIComponent(mapping.order_id)}/paid`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-internal-secret': secret },
    body: JSON.stringify({ paymentId: session.payment_intent, amount: session.amount_total, currency: mapping.currency })
  });
  if (!response.ok) {
    console.error('Order update failed:', response.status, await response.text());
    const error = new Error('Unable to update order; please retry verification');
    error.status = 503;
    throw error;
  }
}

app.post('/webhook', express.raw({ type: 'application/json', limit: '128kb' }), asyncRoute(async (req, res) => {
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!webhookSecret) return res.status(503).json({ error: 'Webhook secret is not configured' });
  if (!Buffer.isBuffer(req.body)) return res.status(400).json({ error: 'Expected JSON body' });
  const client = requireStripe();
  let event;
  try {
    event = client.webhooks.constructEvent(req.body, req.get('stripe-signature'), webhookSecret);
  } catch (error) {
    console.error('Stripe webhook signature error:', error.message);
    return res.status(400).json({ error: 'Invalid webhook signature' });
  }
  if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
    if (typeof event.data?.object?.id !== 'string') return res.status(400).json({ error: 'Invalid checkout event' });
    await reconcile(event.data.object.id);
  }
  res.json({ received: true });
}));

app.use(express.json({ limit: '16kb' }));
app.post('/create', user, asyncRoute(async (req, res) => {
  if (typeof req.body?.orderId !== 'string') return res.status(400).json({ error: 'Order ID is required' });
  const order = await getOrder(req.body.orderId);
  if (order.user_id !== req.user.id) return res.status(404).json({ error: 'Order not found' });
  if (order.status !== 'pending') return res.status(409).json({ error: 'Order is already paid' });
  const client = requireStripe();
  if (!pending.has(order.id)) {
    const request = (async () => {
      const previous = database.prepare('SELECT * FROM stripe_sessions WHERE order_id = ? ORDER BY rowid DESC LIMIT 1').get(order.id);
      if (previous) {
        const session = await client.checkout.sessions.retrieve(previous.session_id);
        if (session.status === 'open' && session.url) return session.url;
        if (session.status !== 'expired') {
          if (session.payment_status === 'paid') await reconcile(session.id);
          const error = new Error('Payment is already completed or processing; refresh your orders');
          error.status = 409;
          throw error;
        }
      }
      const session = await client.checkout.sessions.create({
        mode: 'payment',
        allowed_payment_method_types: ['card'],
        client_reference_id: order.id,
        customer_email: req.user.email,
        line_items: [{
          price_data: { currency: order.currency.toLowerCase(), unit_amount: order.amount / order.quantity, product_data: { name: order.product_name } },
          quantity: order.quantity
        }],
        success_url: `${frontendUrl}/?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${frontendUrl}/?checkout=cancelled`
      });
      if (!session.url) throw new Error('Stripe did not return a checkout URL');
      database.prepare('INSERT INTO stripe_sessions VALUES (?, ?, ?, ?, ?, ?)').run(session.id, order.id, order.user_id, order.amount, order.currency, Date.now());
      return session.url;
    })();
    pending.set(order.id, request);
    request.finally(() => pending.delete(order.id)).catch(() => {});
  }
  res.json({ url: await pending.get(order.id) });
}));
app.post('/verify', user, asyncRoute(async (req, res) => {
  const sessionId = req.body?.sessionId;
  if (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > 256) return res.status(400).json({ error: 'Invalid checkout session' });
  const mapping = database.prepare('SELECT * FROM stripe_sessions WHERE session_id = ? AND user_id = ?').get(sessionId, req.user.id);
  if (!mapping) return res.status(404).json({ error: 'Checkout session not found' });
  await reconcile(sessionId);
  res.json({ status: 'paid' });
}));
app.use(handleErrors);
app.listen(Number(process.env.PAYMENT_PORT || 3003), host, () => console.log('Payment service listening'));
