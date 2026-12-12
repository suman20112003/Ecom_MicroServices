const $ = selector => document.querySelector(selector);
const state = { user: null, products: [], signup: false };
const money = amount => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 }).format(amount / 100);
let noticeTimer;
function notice(message, error = false) {
  const element = $('#notice');
  element.textContent = message;
  element.className = error ? 'error' : '';
  element.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { element.hidden = true; }, 6000);
}
async function api(path, body) {
  const response = await fetch(`/api/${path}`, body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Request failed');
  return result;
}
function renderAccount() {
  const account = $('#account');
  account.replaceChildren();
  if (!state.user) {
    const button = document.createElement('button');
    button.className = 'nav-button';
    button.textContent = 'Sign in / Sign up';
    button.onclick = () => $('#auth-dialog').showModal();
    account.append(button);
    $('#orders').hidden = true;
    return;
  }
  const email = document.createElement('span');
  email.className = 'account-email';
  email.textContent = state.user.email;
  const button = document.createElement('button');
  button.className = 'nav-button';
  button.textContent = 'Log out';
  button.onclick = async () => {
    try { await api('auth/logout', {}); state.user = null; renderAccount(); notice('You are logged out.'); }
    catch (error) { notice(error.message, true); }
  };
  account.append(email, button);
  $('#orders').hidden = false;
}
function renderProducts() {
  const container = $('#products');
  container.replaceChildren();
  const icons = { coffee: '✳', mug: '☕', notebook: '✎' };
  state.products.forEach((product, index) => {
    const card = document.createElement('article');
    card.className = 'product';
    const visual = document.createElement('div');
    visual.className = `product-art product-${index}`;
    visual.textContent = icons[product.id] || '✳';
    const details = document.createElement('div');
    details.className = 'product-details';
    const title = document.createElement('h3');
    title.textContent = product.name;
    const description = document.createElement('p');
    description.textContent = product.description;
    const bottom = document.createElement('div');
    bottom.className = 'product-bottom';
    const price = document.createElement('strong');
    price.textContent = money(product.price);
    const button = document.createElement('button');
    button.className = 'add-button';
    button.textContent = 'Buy now ↗';
    button.onclick = async () => {
      if (!state.user) { $('#auth-dialog').showModal(); return; }
      button.disabled = true;
      try {
        const order = await api('orders/orders', { productId: product.id, quantity: 1 });
        await loadOrders();
        await pay(order.id);
      } catch (error) { notice(error.message, true); }
      finally { button.disabled = false; }
    };
    bottom.append(price, button); details.append(title, description, bottom); card.append(visual, details); container.append(card);
  });
}
async function loadOrders() {
  const orders = await api('orders/orders');
  const list = $('#order-list');
  list.replaceChildren();
  if (!orders.length) { list.textContent = 'No orders yet. Find something you love above.'; return; }
  orders.forEach(order => {
    const row = document.createElement('div');
    row.className = 'order-row';
    const info = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = `${order.product_name} × ${order.quantity}`;
    const detail = document.createElement('p');
    detail.textContent = `${money(order.amount)} · ${new Date(order.created_at).toLocaleDateString()}`;
    info.append(title, detail);
    const action = document.createElement('div');
    if (order.status === 'paid') {
      action.className = 'status';
      action.textContent = '✓ Paid';
    } else {
      const button = document.createElement('button');
      button.className = 'add-button';
      button.textContent = 'Complete payment ↗';
      button.onclick = async () => { button.disabled = true; try { await pay(order.id); } catch (error) { notice(error.message, true); } finally { button.disabled = false; } };
      action.append(button);
    }
    row.append(info, action); list.append(row);
  });
}
async function pay(orderId) {
  const payment = await api('payments/create', { orderId });
  window.location.assign(payment.url);
}
async function verifyReturn() {
  const sessionId = sessionStorage.getItem('pendingStripeSession');
  if (!sessionId) return;
  try {
    await api('payments/verify', { sessionId });
    sessionStorage.removeItem('pendingStripeSession');
    notice('Payment successful! Your order is confirmed.');
  } catch (error) {
    notice(`${error.message}. Reload to retry verification.`, true);
  }
}
function updateAuthMode() {
  $('#auth-title').textContent = state.signup ? 'Join the club.' : 'Welcome back.';
  $('#auth-description').textContent = state.signup ? 'Create your account to start shopping.' : 'Sign in to pick up where you left off.';
  $('#auth-submit').textContent = state.signup ? 'Create account ↗' : 'Sign in ↗';
  $('#auth-switch').textContent = state.signup ? 'Already have an account? Sign in' : 'New around here? Create an account';
  $('#auth-form input[name=password]').autocomplete = state.signup ? 'new-password' : 'current-password';
}
$('#auth-switch').onclick = () => { state.signup = !state.signup; updateAuthMode(); };
$('#close-dialog').onclick = () => $('#auth-dialog').close();
$('#auth-form').onsubmit = async event => {
  event.preventDefault();
  const button = $('#auth-submit');
  button.disabled = true;
  try {
    const form = new FormData(event.currentTarget);
    state.user = await api(`auth/${state.signup ? 'signup' : 'login'}`, { email: form.get('email'), password: form.get('password') });
    event.currentTarget.reset();
    $('#auth-dialog').close();
    renderAccount();
    await verifyReturn();
    await loadOrders();
    notice('Welcome to Little Store!');
  } catch (error) { notice(error.message, true); }
  finally { button.disabled = false; }
};
async function start() {
  const params = new URLSearchParams(location.search);
  if (params.get('checkout') === 'success' && params.get('session_id')) {
    sessionStorage.setItem('pendingStripeSession', params.get('session_id'));
    history.replaceState(null, '', location.pathname);
  } else if (params.get('checkout') === 'cancelled') {
    history.replaceState(null, '', location.pathname);
    notice('Checkout cancelled. You can retry from your orders.');
  }
  try { state.products = await api('orders/products'); renderProducts(); }
  catch (error) { $('#products').textContent = 'Products could not be loaded.'; notice(error.message, true); }
  try {
    const response = await fetch('/api/auth/me');
    if (response.ok) state.user = await response.json();
    else if (response.status !== 401) throw new Error('Could not load your account');
    renderAccount();
    if (state.user) {
      await verifyReturn();
      await loadOrders();
    } else if (sessionStorage.getItem('pendingStripeSession')) {
      notice('Please sign in to confirm your payment.');
    }
  } catch (error) { notice(error.message, true); }
}
start();
