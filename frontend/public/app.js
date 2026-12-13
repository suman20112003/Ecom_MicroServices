const $ = selector => document.querySelector(selector);
const state = { user: null, products: [], authMode: 'login', resetToken: null };
const money = amount => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 }).format(amount / 100);
let noticeTimer;
function notice(message, error = false) {
  const element = $('#auth-dialog').open ? $('#auth-notice') : $('#notice');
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
  let result;
  try { result = await response.json(); }
  catch { throw new Error(`The server returned an invalid response (HTTP ${response.status}). Please try again.`); }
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
  const { authMode } = state;
  const email = $('#auth-form input[name=email]');
  const password = $('#auth-form input[name=password]');
  const titles = { login: 'Welcome back.', signup: 'Join the club.', forgot: 'Forgot password?', reset: 'Choose a new password.' };
  const descriptions = {
    login: 'Sign in to pick up where you left off.',
    signup: 'Create your account to start shopping.',
    forgot: 'Enter your email and we will send reset instructions.',
    reset: 'Enter a new password for your account.'
  };
  const labels = { login: 'Sign in ↗', signup: 'Create account ↗', forgot: 'Send reset link ↗', reset: 'Reset password ↗' };
  $('#auth-title').textContent = titles[authMode];
  $('#auth-description').textContent = descriptions[authMode];
  $('#auth-submit').textContent = labels[authMode];
  $('#auth-switch').textContent = authMode === 'login' ? 'New around here? Create an account' : 'Back to sign in';
  $('#forgot-password').hidden = authMode !== 'login';
  $('#auth-email-label').hidden = authMode === 'reset';
  email.disabled = authMode === 'reset';
  $('#auth-password-label').hidden = authMode === 'forgot';
  password.disabled = authMode === 'forgot';
  password.autocomplete = authMode === 'login' ? 'current-password' : 'new-password';
}
$('#auth-switch').onclick = () => {
  state.authMode = state.authMode === 'login' ? 'signup' : 'login';
  state.resetToken = null;
  updateAuthMode();
};
$('#forgot-password').onclick = () => { state.authMode = 'forgot'; updateAuthMode(); };
$('#close-dialog').onclick = () => $('#auth-dialog').close();
$('#auth-form').onsubmit = async event => {
  event.preventDefault();
  const formElement = event.currentTarget;
  const button = $('#auth-submit');
  button.disabled = true;
  try {
    const form = new FormData(formElement);
    if (state.authMode === 'forgot') {
      const result = await api('auth/forgot-password', { email: form.get('email') });
      notice(result.message);
      state.authMode = 'login';
      updateAuthMode();
      return;
    }
    if (state.authMode === 'reset') {
      const result = await api('auth/reset-password', { token: state.resetToken, password: form.get('password') });
      notice(result.message);
      state.resetToken = null;
      state.authMode = 'login';
      formElement.reset();
      updateAuthMode();
      return;
    }
    state.user = await api(`auth/${state.authMode}`, { email: form.get('email'), password: form.get('password') });
    formElement.reset();
    $('#auth-dialog').close();
    renderAccount();
    notice('Welcome to Little Store!');
    try { await verifyReturn(); await loadOrders(); }
    catch (error) { notice(`Signed in, but orders could not be loaded: ${error.message}`, true); }
  } catch (error) { notice(error.message, true); }
  finally { button.disabled = false; }
};
async function start() {
  const resetToken = new URLSearchParams(location.hash.slice(1)).get('reset');
  if (resetToken) {
    history.replaceState(null, '', `${location.pathname}${location.search}`);
    state.resetToken = resetToken;
    state.authMode = 'reset';
    updateAuthMode();
    $('#auth-dialog').showModal();
  }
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
