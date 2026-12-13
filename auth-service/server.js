const express = require('express');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const nodemailer = require('nodemailer');
const { host, db, internal, handleErrors, asyncRoute } = require('./lib/common');
const scrypt = promisify(crypto.scrypt);
const database = db('auth');
database.exec(`
  CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, salt TEXT NOT NULL, password_hash TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS password_resets (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL);
`);
const app = express();
const resetRequests = new Map();
const resetMessage = 'If an account exists for that email, password reset instructions have been sent.';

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

function validEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

app.post('/forgot-password', asyncRoute(async (req, res) => {
  const email = validEmail(req.body?.email);
  if (!email) return res.status(400).json({ error: 'Enter a valid email address' });
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_FROM, FRONTEND_URL } = process.env;
  const port = Number(SMTP_PORT);
  let frontendUrl;
  try {
    frontendUrl = new URL(FRONTEND_URL);
    if (!['http:', 'https:'].includes(frontendUrl.protocol)) throw new Error('Unsupported frontend URL');
  } catch {
    console.error('Password reset frontend URL is not configured correctly');
    return res.status(503).json({ error: 'Password reset is temporarily unavailable' });
  }
  if (!SMTP_HOST || !Number.isInteger(port) || port < 1 || port > 65535 ||
      !SMTP_USER || !SMTP_PASSWORD || !SMTP_FROM || !FRONTEND_URL) {
    console.error('Password reset email is not configured');
    return res.status(503).json({ error: 'Password reset is temporarily unavailable' });
  }
  const now = Date.now();
  for (const [key, entry] of resetRequests) if (entry.expires <= now) resetRequests.delete(key);
  const emailKey = `email:${crypto.createHash('sha256').update(email).digest('hex')}`;
  const keys = [emailKey, `ip:${req.ip}`];
  if (keys.some(key => (resetRequests.get(key)?.count || 0) >= (key === emailKey ? 5 : 1000))) {
    return res.status(429).json({ error: 'Too many reset requests. Please try again later.' });
  }
  for (const key of keys) {
    const entry = resetRequests.get(key) || { count: 0, expires: now + 3600000 };
    entry.count++;
    resetRequests.set(key, entry);
  }
  const account = database.prepare('SELECT id FROM users WHERE email = ?').get(email);
  let token;
  let text = 'No reset link was generated. Check that you entered the email address used to register, or create an account if you have not signed up.';
  if (account) {
    token = crypto.randomBytes(32).toString('hex');
    const hash = crypto.createHash('sha256').update(token).digest('hex');
    database.prepare('DELETE FROM password_resets WHERE expires_at <= ? OR user_id = ?').run(now, account.id);
    database.prepare('INSERT INTO password_resets VALUES (?, ?, ?)').run(hash, account.id, now + 30 * 60000);
    const link = new URL('/', frontendUrl);
    link.hash = `reset=${token}`;
    text = `Reset your password using this link, which expires in 30 minutes:\n\n${link}\n\nIf you did not request this, ignore this email.`;
  }
  const transport = nodemailer.createTransport({
    host: SMTP_HOST, port, secure: port === 465, requireTLS: true,
    auth: { user: SMTP_USER, pass: SMTP_PASSWORD }
  });
  try {
    await transport.sendMail({ from: SMTP_FROM, to: email, subject: 'Password reset', text });
  } catch (error) {
    if (token) database.prepare('DELETE FROM password_resets WHERE token_hash = ?').run(crypto.createHash('sha256').update(token).digest('hex'));
    console.error('Password reset email delivery failed:', error.message);
    return res.status(503).json({ error: 'Password reset is temporarily unavailable' });
  } finally {
    transport.close();
  }
  res.json({ message: resetMessage });
}));

app.post('/reset-password', asyncRoute(async (req, res) => {
  const { token, password } = req.body || {};
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token) ||
      typeof password !== 'string' || password.length < 8 || password.length > 128) {
    return res.status(400).json({ error: 'Enter a valid reset link and a password of 8–128 characters' });
  }
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  if (!database.prepare('SELECT 1 FROM password_resets WHERE token_hash = ? AND expires_at > ?').get(tokenHash, Date.now())) {
    return res.status(400).json({ error: 'Reset link is invalid or expired' });
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = (await scrypt(password, salt, 64)).toString('hex');
  database.exec('BEGIN IMMEDIATE');
  try {
    const reset = database.prepare('SELECT user_id FROM password_resets WHERE token_hash = ? AND expires_at > ?').get(tokenHash, Date.now());
    if (!reset) {
      database.exec('ROLLBACK');
      return res.status(400).json({ error: 'Reset link is invalid or expired' });
    }
    database.prepare('UPDATE users SET salt = ?, password_hash = ? WHERE id = ?').run(salt, hash, reset.user_id);
    database.prepare('DELETE FROM password_resets WHERE user_id = ?').run(reset.user_id);
    database.prepare('DELETE FROM sessions WHERE user_id = ?').run(reset.user_id);
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
  res.json({ message: 'Password updated. Please sign in.' });
}));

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
