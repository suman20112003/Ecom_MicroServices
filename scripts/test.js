const { spawn } = require('node:child_process');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const vm = require('node:vm');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const { DatabaseSync } = require('node:sqlite');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

async function port() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const number = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return number;
}
async function testAuthForm() {
  const source = await readFile(path.join(__dirname, '..', 'frontend', 'public', 'app.js'), 'utf8');
  for (const mode of ['login', 'signup', 'reset']) {
    const elements = new Map();
    function element(selector) {
      if (!elements.has(selector)) elements.set(selector, {
        open: false, hidden: false, disabled: false, resetCount: 0,
        reset() { this.resetCount++; },
        showModal() { this.open = true; },
        close() { this.open = false; },
        replaceChildren() {}, append() {}
      });
      return elements.get(selector);
    }
    const context = vm.createContext({
      document: { querySelector: element, createElement: () => ({}) },
      FormData: class { get(name) { return name === 'email' ? 'test@example.com' : 'strongpassword'; } },
      fetch: async url => ({
        ok: url !== '/api/auth/me', status: url === '/api/auth/me' ? 401 : 200,
        json: async () => url === '/api/orders/products' || url === '/api/orders/orders' ? [] :
          url === '/api/auth/reset-password' ? { message: 'Password updated. Please sign in.' } :
            { email: 'test@example.com' }
      }),
      Intl, URLSearchParams, Date, setTimeout: () => 1, clearTimeout() {},
      location: { search: '', hash: '', pathname: '/' },
      history: { replaceState() {} },
      sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} }
    });
    vm.runInContext(source, context);
    await new Promise(resolve => setImmediate(resolve));
    vm.runInContext(`state.authMode = '${mode}'; state.resetToken = 'test-token';`, context);
    const form = element('#auth-form');
    element('#auth-dialog').showModal();
    const event = { currentTarget: form, preventDefault() {} };
    const submission = form.onsubmit(event);
    event.currentTarget = null;
    await submission;
    assert.equal(form.resetCount, 1, `${mode} should reset the form after its request`);
    if (mode === 'reset') {
      assert.equal(element('#auth-title').textContent, 'Welcome back.');
    } else {
      assert.equal(element('#auth-dialog').open, false, `${mode} should close the dialog`);
    }
  }
}
async function main() {
  await testAuthForm();
  const data = await mkdtemp(path.join(os.tmpdir(), 'little-store-test-'));
  const children = [];
  let invalidUpstream;
  try {
    const [authPort, orderPort, paymentPort, frontendPort] = await Promise.all([port(), port(), port(), port()]);
    const auth = `http://127.0.0.1:${authPort}`, order = `http://127.0.0.1:${orderPort}`;
    const payment = `http://127.0.0.1:${paymentPort}`, front = `http://127.0.0.1:${frontendPort}`;
    const env = {
      ...process.env, INTERNAL_SECRET: 'test-secret-which-is-at-least-32-characters',
      HOST: '127.0.0.1', DATA_DIR: data, AUTH_PORT: String(authPort), ORDER_PORT: String(orderPort),
      PAYMENT_PORT: String(paymentPort), FRONTEND_PORT: String(frontendPort),
      AUTH_URL: auth, ORDER_URL: order, PAYMENT_URL: payment, FRONTEND_URL: front,
      STRIPE_SECRET_KEY: 'sk_test_mock', STRIPE_WEBHOOK_SECRET: 'whsec_mock',
      SMTP_HOST: 'smtp.example.test', SMTP_PORT: '587', SMTP_USER: 'test', SMTP_PASSWORD: 'test',
      SMTP_FROM: 'store@example.test',
      NODE_OPTIONS: `--require=${path.join(__dirname, 'mock-stripe.js')}`
    };
    for (const folder of ['auth-service', 'order-service', 'payment-service', 'frontend']) {
      const child = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..', folder), env, stdio: 'inherit' });
      children.push(child);
    }
    async function wait(url) {
      for (let i = 0; i < 100; i++) {
        try { await fetch(url); return; } catch { await new Promise(resolve => setTimeout(resolve, 50)); }
      }
      throw new Error(`Server did not start: ${url}`);
    }
    await Promise.all([wait(`${auth}/me`), wait(`${order}/products`), wait(`${payment}/unknown`), wait(front)]);
    async function request(url, body, cookie, origin = front) {
      return fetch(url, { method: body === undefined ? 'GET' : 'POST',
        headers: { 'content-type': 'application/json', origin, ...(cookie ? { cookie } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    }
    const credentials = { email: 'test@example.com', password: 'strongpassword' };
    let response = await request(`${front}/api/auth/signup`, credentials);
    assert.equal(response.status, 201);
    const cookie = response.headers.get('set-cookie').split(';')[0];
    response = await request(`${front}/api/auth/signup`, credentials);
    assert.equal(response.status, 409);
    response = await request(`${front}/api/auth/login`, { ...credentials, password: 'wrongpassword' });
    assert.equal(response.status, 401);
    response = await request(`${front}/api/auth/login`, credentials);
    assert.equal(response.status, 200);
    response = await request(`${front}/api/orders/orders`, { productId: 'coffee', quantity: 1 });
    assert.equal(response.status, 401);
    response = await request(`${front}/api/orders/orders`, { productId: 'coffee', quantity: 1, amount: 1 }, cookie);
    assert.equal(response.status, 201);
    const created = await response.json();
    assert.equal(created.amount, 49900);
    response = await request(`${front}/api/orders/orders`, { productId: 'coffee', quantity: 0 }, cookie);
    assert.equal(response.status, 400);
    response = await request(`${front}/api/orders/orders`, undefined, cookie);
    assert.equal((await response.json()).length, 1);
    response = await request(`${front}/api/payments/create`, { orderId: created.id }, cookie);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).url, 'https://checkout.stripe.com/cs_test_1');
    response = await request(`${front}/api/payments/create`, { orderId: created.id }, cookie);
    assert.equal((await response.json()).url, 'https://checkout.stripe.com/cs_test_1');
    const verification = { sessionId: 'cs_test_1' };
    response = await request(`${front}/api/payments/verify`, verification, cookie);
    assert.equal(response.status, 400);
    response = await request(`${front}/api/orders/orders`, undefined, cookie);
    assert.equal((await response.json())[0].status, 'pending');
    response = await request(`${front}/api/payments/verify`, verification, cookie);
    assert.equal(response.status, 200);
    response = await request(`${front}/api/orders/orders`, undefined, cookie);
    assert.equal((await response.json())[0].status, 'paid');
    response = await request(`${order}/internal/orders/${created.id}/paid`, { paymentId: 'fake', amount: 49900, currency: 'INR' });
    assert.equal(response.status, 403);
    response = await request(`${front}/api/auth/signup`, { email: 'other@example.com', password: 'strongpassword' });
    const otherCookie = response.headers.get('set-cookie').split(';')[0];
    response = await request(`${front}/api/payments/verify`, verification, otherCookie);
    assert.equal(response.status, 404);
    response = await request(`${payment}/webhook`, { type: 'checkout.session.completed' });
    assert.equal(response.status, 400);
    response = await request(`${front}/api/orders/orders`, { productId: 'coffee', quantity: 1 }, cookie);
    const webhookOrder = await response.json();
    response = await request(`${front}/api/payments/create`, { orderId: webhookOrder.id }, cookie);
    assert.equal(response.status, 200);
    const event = JSON.stringify({ type: 'checkout.session.completed', data: { object: { id: 'cs_test_2' } } });
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = crypto.createHmac('sha256', 'whsec_mock').update(`${timestamp}.${event}`).digest('hex');
    response = await fetch(`${payment}/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': `t=${timestamp},v1=${signature}` }, body: event });
    assert.equal(response.status, 200);
    response = await fetch(`${payment}/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': `t=${timestamp},v1=${signature}` }, body: event });
    assert.equal(response.status, 200);
    response = await request(`${front}/api/orders/orders`, undefined, cookie);
    assert.equal((await response.json()).find(item => item.id === webhookOrder.id).status, 'paid');
    response = await request(`${front}/api/orders/orders`, { productId: 'coffee', quantity: 1 }, cookie);
    const mismatchOrder = await response.json();
    response = await request(`${front}/api/payments/create`, { orderId: mismatchOrder.id }, cookie);
    assert.equal(response.status, 200);
    response = await request(`${front}/api/payments/verify`, { sessionId: 'cs_test_3' }, cookie);
    assert.equal(response.status, 400);
    response = await request(`${front}/api/orders/orders`, undefined, cookie);
    assert.equal((await response.json()).find(item => item.id === mismatchOrder.id).status, 'pending');
    response = await request(`${front}/api/auth/logout`, {}, cookie, 'https://evil.example');
    assert.equal(response.status, 403);
    response = await request(`${front}/api/auth/logout`, {}, cookie);
    assert.equal(response.status, 200);
    response = await request(`${front}/api/auth/me`, undefined, cookie);
    assert.equal(response.status, 401);
    response = await request(`${front}/api/auth/login`, credentials);
    const resetCookie = response.headers.get('set-cookie').split(';')[0];
    response = await request(`${front}/api/auth/forgot-password`, { email: credentials.email });
    assert.equal(response.status, 200);
    const knownMessage = (await response.json()).message;
    const mail = JSON.parse(await readFile(path.join(data, 'reset-mail.json'), 'utf8'));
    const resetUrl = mail.text.match(/https?:\/\/\S+/)[0];
    const token = new URLSearchParams(new URL(resetUrl).hash.slice(1)).get('reset');
    assert.match(token, /^[a-f0-9]{64}$/);
    response = await request(`${front}/api/auth/forgot-password`, { email: 'unknown@example.com' });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).message, knownMessage);
    const unknownMail = JSON.parse(await readFile(path.join(data, 'reset-mail.json'), 'utf8'));
    assert.match(unknownMail.text, /No reset link was generated/);
    assert.doesNotMatch(unknownMail.text, /#reset=/);
    response = await request(`${front}/api/auth/reset-password`, { token, password: 'newstrongpassword' });
    assert.equal(response.status, 200);
    response = await request(`${front}/api/auth/reset-password`, { token, password: 'anotherpassword' });
    assert.equal(response.status, 400);
    response = await request(`${front}/api/auth/me`, undefined, resetCookie);
    assert.equal(response.status, 401);
    response = await request(`${front}/api/auth/login`, credentials);
    assert.equal(response.status, 401);
    response = await request(`${front}/api/auth/login`, { ...credentials, password: 'newstrongpassword' });
    assert.equal(response.status, 200);
    response = await request(`${front}/api/auth/forgot-password`, { email: credentials.email });
    assert.equal(response.status, 200);
    const expiryMail = JSON.parse(await readFile(path.join(data, 'reset-mail.json'), 'utf8'));
    const expiryUrl = new URL(expiryMail.text.match(/https?:\/\/\S+/)[0]);
    const expiredToken = new URLSearchParams(expiryUrl.hash.slice(1)).get('reset');
    const database = new DatabaseSync(path.join(data, 'auth.sqlite'));
    database.prepare('UPDATE password_resets SET expires_at = 0').run();
    database.close();
    response = await request(`${front}/api/auth/reset-password`, { token: expiredToken, password: 'newstrongpassword' });
    assert.equal(response.status, 400);
    response = await request(`${front}/api/auth/forgot-password`, { email: 'delivery-failure@example.com' });
    assert.equal(response.status, 503);
    for (let i = 0; i < 4; i++) {
      response = await request(`${front}/api/auth/forgot-password`, { email: 'unknown@example.com' });
      assert.equal(response.status, 200);
    }
    response = await request(`${front}/api/auth/forgot-password`, { email: 'unknown@example.com' });
    assert.equal(response.status, 429);

    invalidUpstream = http.createServer((req, res) => {
      res.writeHead(503, { 'content-type': 'text/html' });
      res.end('<html>Service unavailable</html>');
    });
    await new Promise(resolve => invalidUpstream.listen(0, '127.0.0.1', resolve));
    const proxyPort = await port();
    const proxyUrl = `http://127.0.0.1:${proxyPort}`;
    children.push(spawn(process.execPath, ['server.js'], {
      cwd: path.join(__dirname, '..', 'frontend'),
      env: { ...env, FRONTEND_PORT: String(proxyPort), FRONTEND_URL: proxyUrl,
        ORDER_URL: `http://127.0.0.1:${invalidUpstream.address().port}` },
      stdio: 'inherit'
    }));
    await wait(`${proxyUrl}/health`);
    response = await request(`${proxyUrl}/api/orders/products`);
    assert.equal(response.status, 502);
    assert.equal((await response.json()).error, 'orders service returned an invalid response');
    console.log('Integration checks passed');
  } finally {
    await Promise.all(children.map(child => new Promise(resolve => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve();
      child.once('exit', resolve);
      child.kill();
    })));
    if (invalidUpstream) await new Promise(resolve => invalidUpstream.close(resolve));
    await rm(data, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
