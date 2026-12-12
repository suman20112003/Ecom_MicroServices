const express = require('express');
const crypto = require('node:crypto');
const { host, db, internal, user, handleErrors } = require('./lib/common');
const database = db('orders');
database.exec(`CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, product_id TEXT NOT NULL, product_name TEXT NOT NULL,
  quantity INTEGER NOT NULL, amount INTEGER NOT NULL, currency TEXT NOT NULL, status TEXT NOT NULL,
  payment_id TEXT UNIQUE, created_at INTEGER NOT NULL
)`);
const products = [
  { id: 'coffee', name: 'Coffee beans', description: 'A fresh bag of coffee beans', price: 49900 },
  { id: 'mug', name: 'Ceramic mug', description: 'Your everyday coffee companion', price: 29900 },
  { id: 'notebook', name: 'Notebook', description: 'A place for your next big idea', price: 19900 }
];
const app = express();

app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok' });
});
app.use(express.json({ limit: '16kb' }));
app.get('/products', (req, res) => res.json(products));
app.get('/orders', user, (req, res) => res.json(database.prepare('SELECT id, product_id, product_name, quantity, amount, currency, status, payment_id, created_at FROM orders WHERE user_id = ? ORDER BY created_at DESC').all(req.user.id)));
app.post('/orders', user, (req, res) => {
  const product = products.find(item => item.id === req.body?.productId);
  const quantity = req.body?.quantity;
  if (!product || !Number.isInteger(quantity) || quantity < 1 || quantity > 10) return res.status(400).json({ error: 'Choose a product and a quantity between 1 and 10' });
  const order = { id: crypto.randomUUID(), user_id: req.user.id, product_id: product.id, product_name: product.name, quantity, amount: product.price * quantity, currency: 'INR', status: 'pending', payment_id: null, created_at: Date.now() };
  database.prepare('INSERT INTO orders VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(...Object.values(order));
  res.status(201).json(order);
});
app.get('/internal/orders/:id', internal, (req, res) => {
  const order = database.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  res.json(order);
});
app.post('/internal/orders/:id/paid', internal, (req, res) => {
  const { paymentId, amount, currency } = req.body || {};
  const order = database.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  if (typeof paymentId !== 'string' || !paymentId || amount !== order.amount || currency !== order.currency) return res.status(400).json({ error: 'Payment does not match order' });
  if (order.status === 'paid') {
    if (order.payment_id !== paymentId) return res.status(409).json({ error: 'Order already paid with a different payment' });
    return res.json({ status: 'paid' });
  }
  try {
    database.prepare("UPDATE orders SET status = 'paid', payment_id = ? WHERE id = ? AND status = 'pending'").run(paymentId, order.id);
  } catch (error) {
    if (error.code === 'ERR_SQLITE_ERROR' && error.message.includes('UNIQUE constraint failed')) return res.status(409).json({ error: 'Payment already used' });
    throw error;
  }
  res.json({ status: 'paid' });
});
app.use(handleErrors);
app.listen(Number(process.env.ORDER_PORT || 3002), host, () => console.log('Order service listening'));
