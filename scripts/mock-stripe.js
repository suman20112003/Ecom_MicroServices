const Module = require('node:module');
const path = require('node:path');
const assert = require('node:assert/strict');
const Stripe = require(path.join(__dirname, '..', 'payment-service', 'node_modules', 'stripe'));
const originalLoad = Module._load;
const sessions = new Map();
let sequence = 0;
Module._load = function (request, parent, isMain) {
  if (request === 'nodemailer') return {
    createTransport: () => ({
      sendMail: async message => {
        if (message.to === 'delivery-failure@example.com') throw new Error('Mock SMTP failure');
        require('node:fs').writeFileSync(path.join(process.env.DATA_DIR, 'reset-mail.json'), JSON.stringify(message));
      },
      close: () => {}
    })
  };
  if (request !== 'stripe') return originalLoad.call(this, request, parent, isMain);
  return class MockStripe {
    constructor(key) {
      this.webhooks = new Stripe(key).webhooks;
      this.checkout = { sessions: {
        create: async params => {
          assert.equal(params.mode, 'payment');
          assert.deepEqual(params.allowed_payment_method_types, ['card']);
          assert.equal(params.payment_method_types, undefined);
          assert.equal(params.success_url, `${process.env.FRONTEND_URL}/?checkout=success&session_id={CHECKOUT_SESSION_ID}`);
          assert.equal(params.cancel_url, `${process.env.FRONTEND_URL}/?checkout=cancelled`);
          assert.equal(params.line_items[0].price_data.currency, 'inr');
          const id = `cs_test_${++sequence}`;
          const item = params.line_items[0];
          const session = {
            id, url: `https://checkout.stripe.com/${id}`, mode: params.mode, status: 'open',
            payment_status: 'unpaid', amount_total: item.price_data.unit_amount * item.quantity,
            currency: item.price_data.currency, client_reference_id: params.client_reference_id,
            payment_intent: `pi_test_${sequence}`, reads: 0
          };
          sessions.set(id, session);
          return { ...session };
        },
        retrieve: async id => {
          const session = sessions.get(id);
          if (!session) throw new Error('Unknown mock session');
          session.reads++;
          if ((id === 'cs_test_1' && session.reads >= 3) || id !== 'cs_test_1') {
            session.status = 'complete';
            session.payment_status = 'paid';
          }
          return { ...session, amount_total: id === 'cs_test_3' ? session.amount_total - 1 : session.amount_total };
        }
      } };
    }
  };
};
