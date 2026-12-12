const express = require('express');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { host, db, internal, handleErrors, asyncRoute } = require('./lib/common');
const scrypt = promisify(crypto.scrypt);
const database = db('auth');
database.exec(`
  CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, salt TEXT NOT NULL, password_hash TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL);
`);
const app = express();

app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok' });
});
app.use(express.json({ limit: '16kb' }));

function session(req) {
  const match = /(?:^|;\s*)session=([a-f0-9]{64})(?:;|$)/.exec(req.get('cookie') || '');
  if (!match) return null;
  const hash = crypto.createHash('sha256').update(match[1]).digest('hex');
  return database.prepare('SELECT users.id, users.email FROM sessions JOIN users ON users.id = sessions.user_id WHERE token_hash = ? AND expires_at > ?').get(hash, Date.now());
}

function setSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  database.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
  database.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(hash, userId, Date.now() + 7 * 86400000);
  res.cookie('session', token, { httpOnly: true, sameSite: 'lax', secure: process.env.COOKIE_SECURE === 'true', maxAge: 7 * 86400000, path: '/' });
}

function credentials(body) {
  if (!body || typeof body.email !== 'string' || typeof body.password !== 'string') return null;
  const email = body.email.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || body.password.length < 8 || body.password.length > 128) return null;
  return { email, password: body.password };
}

app.post('/signup', asyncRoute(async (req, res) => {
  const input = credentials(req.body);
  if (!input) return res.status(400).json({ error: 'Enter a valid email and a password of 8–128 characters' });
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = (await scrypt(input.password, salt, 64)).toString('hex');
  const id = crypto.randomUUID();
  try {
    database.prepare('INSERT INTO users VALUES (?, ?, ?, ?)').run(id, input.email, salt, hash);
  } catch (error) {
    if (error.code === 'ERR_SQLITE_ERROR' && error.message.includes('UNIQUE constraint failed')) return res.status(409).json({ error: 'Email is already registered' });
    throw error;
  }
  setSession(res, id);
  res.status(201).json({ id, email: input.email });
}));

app.post('/login', asyncRoute(async (req, res) => {
  const input = credentials(req.body);
  if (!input) return res.status(400).json({ error: 'Enter a valid email and a password of 8–128 characters' });
  const record = database.prepare('SELECT * FROM users WHERE email = ?').get(input.email);
  const hash = await scrypt(input.password, record ? record.salt : '00000000000000000000000000000000', 64);
  if (!record || !crypto.timingSafeEqual(hash, Buffer.from(record.password_hash, 'hex'))) return res.status(401).json({ error: 'Invalid email or password' });
  setSession(res, record.id);
  res.json({ id: record.id, email: record.email });
}));

app.post('/logout', (req, res) => {
  const match = /(?:^|;\s*)session=([a-f0-9]{64})(?:;|$)/.exec(req.get('cookie') || '');
  if (match) database.prepare('DELETE FROM sessions WHERE token_hash = ?').run(crypto.createHash('sha256').update(match[1]).digest('hex'));
  res.clearCookie('session', { httpOnly: true, sameSite: 'lax', secure: process.env.COOKIE_SECURE === 'true', path: '/' });
  res.json({ message: 'Logged out' });
});
app.get('/me', (req, res) => {
  const current = session(req);
  if (!current) return res.status(401).json({ error: 'Please log in' });
  res.json(current);
});
app.get('/internal/session', internal, (req, res) => {
  const current = session(req);
  if (!current) return res.status(401).json({ error: 'Please log in' });
  res.json(current);
});
app.use(handleErrors);
app.listen(Number(process.env.AUTH_PORT || 3001), host, () => console.log('Auth service listening'));
