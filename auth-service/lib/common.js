require('dotenv').config();
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const host = process.env.HOST || '127.0.0.1';
const authUrl = process.env.AUTH_URL || 'http://127.0.0.1:3001';
const orderUrl = process.env.ORDER_URL || 'http://127.0.0.1:3002';
const paymentUrl = process.env.PAYMENT_URL || 'http://127.0.0.1:3003';
const secret = process.env.INTERNAL_SECRET;
if (!secret || secret.length < 32 || secret.startsWith('replace-with-')) {
  throw new Error('Set INTERNAL_SECRET to a random value of at least 32 characters in .env');
}

function db(name) {
  const dir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
  fs.mkdirSync(dir, { recursive: true });
  const database = new DatabaseSync(path.join(dir, `${name}.sqlite`));
  database.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  return database;
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function internal(req, res, next) {
  if (!safeEqual(req.get('x-internal-secret'), secret)) return res.status(403).json({ error: 'Forbidden' });
  next();
}

async function user(req, res, next) {
  try {
    const response = await fetch(`${authUrl}/internal/session`, {
      headers: { cookie: req.get('cookie') || '', 'x-internal-secret': secret }
    });
    if (response.status === 401) return res.status(401).json({ error: 'Please log in' });
    if (!response.ok) throw new Error(`Auth service returned ${response.status}`);
    req.user = await response.json();
    next();
  } catch (error) {
    console.error('Authentication service error:', error.message);
    res.status(503).json({ error: 'Authentication service unavailable' });
  }
}

function handleErrors(error, req, res, next) {
  console.error(error);
  if (res.headersSent) return next(error);
  res.status(error.status || 500).json({ error: error.status && error.status < 500 ? error.message : 'Internal server error' });
}

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

module.exports = { host, authUrl, orderUrl, paymentUrl, secret, db, safeEqual, internal, user, handleErrors, asyncRoute };
