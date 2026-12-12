const { spawn } = require('node:child_process');
const { mkdtemp, rm } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

async function port() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const number = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return number;
}
async function main() {
  const data = await mkdtemp(path.join(os.tmpdir(), 'little-store-test-'));
  const children = [];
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
    console.log('Integration checks passed');
  } finally {
    await Promise.all(children.map(child => new Promise(resolve => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve();
      child.once('exit', resolve);
      child.kill();
    })));
    await rm(data, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
