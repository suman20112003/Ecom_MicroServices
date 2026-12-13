require('dotenv').config();
const express = require('express');
const path = require('node:path');
const app = express();

app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok' });
});
const origin = process.env.FRONTEND_URL || 'http://localhost:3000';
const targets = {
  auth: process.env.AUTH_URL || 'http://127.0.0.1:3001',
  orders: process.env.ORDER_URL || 'http://127.0.0.1:3002',
  payments: process.env.PAYMENT_URL || 'http://127.0.0.1:3003'
};
const routes = {
  auth: new Set(['/signup', '/login', '/logout', '/me', '/forgot-password', '/reset-password']),
  orders: new Set(['/products', '/orders']),
  payments: new Set(['/create', '/verify'])
};
app.use(express.json({ limit: '16kb' }));
app.use('/api/:service', async (req, res) => {
  const service = req.params.service;
  if (!routes[service]?.has(req.path)) return res.status(404).json({ error: 'Not found' });
  if (!['GET', 'POST'].includes(req.method)) return res.status(405).json({ error: 'Method not allowed' });
  if (req.method === 'POST' && req.get('origin') !== origin) return res.status(403).json({ error: 'Invalid request origin' });
  try {
    const response = await fetch(`${targets[service]}${req.path}`, {
      method: req.method,
      headers: { 'content-type': 'application/json', cookie: req.get('cookie') || '' },
      ...(req.method === 'POST' ? { body: JSON.stringify(req.body || {}) } : {})
    });
    const text = await response.text();
    try {
      JSON.parse(text);
    } catch {
      console.error(`${service} service returned invalid JSON (HTTP ${response.status})`);
      return res.status(502).json({ error: `${service} service returned an invalid response` });
    }
    const cookie = response.headers.get('set-cookie');
    if (cookie) res.set('set-cookie', cookie);
    res.status(response.status).type('application/json').send(text);
  } catch (error) {
    console.error(`${service} service error:`, error.message);
    res.status(503).json({ error: `${service} service unavailable` });
  }
});
app.use(express.static(path.join(__dirname, 'public')));
app.use((error, req, res, next) => {
  console.error(error);
  if (res.headersSent) return next(error);
  res.status(error.status || 500).json({ error: error.status && error.status < 500 ? error.message : 'Internal server error' });
});
app.listen(Number(process.env.FRONTEND_PORT || 3000), process.env.HOST || '127.0.0.1', () => console.log(`Frontend listening at ${origin}`));
