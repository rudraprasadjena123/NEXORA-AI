import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';
import { createFirebaseTokenVerifier } from '../ai/authVerifier';
import { createBillingRouter } from '../ai/billingRoutes';
import {
  InMemoryFirestoreDatabase,
  ServerPersistenceStore,
} from '../ai/firestorePersistence';
import {
  computeRazorpayPaymentSignature,
  computeRazorpayWebhookSignature,
} from '../ai/razorpayBilling';
import {
  DEMO_ACTIVATION_MESSAGE,
  SUBSCRIPTION_DURATION_MS,
} from '../ai/subscriptionAuthority';

const TEST_PROJECT_ID = 'test-nexora-project';
const TEST_KEY_ID = 'rzp_test_unit123456';
const TEST_KEY_SECRET = 'rzp_test_secret_abcdef';
const TEST_WEBHOOK_SECRET = 'whsec_unit_987654';

function base64Url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function createTestKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  return { publicPem, privateKey };
}

function signTestIdToken(
  privateKey: crypto.KeyObject,
  params: {
    uid: string;
    email?: string;
    nowSec: number;
    expOffsetSec?: number;
    aud?: string;
    iss?: string;
    alg?: string;
    kid?: string;
  }
): string {
  const header = { alg: params.alg ?? 'RS256', kid: params.kid ?? 'kid-1', typ: 'JWT' };
  const payload = {
    aud: params.aud ?? TEST_PROJECT_ID,
    iss: params.iss ?? `https://securetoken.google.com/${TEST_PROJECT_ID}`,
    sub: params.uid,
    email: params.email ?? `${params.uid}@example.com`,
    email_verified: true,
    iat: params.nowSec - 10,
    auth_time: params.nowSec - 10,
    exp: params.nowSec + (params.expOffsetSec ?? 3600),
    firebase: { sign_in_provider: 'google.com' },
  };
  const unsigned = `${base64Url(JSON.stringify(header))}.${base64Url(JSON.stringify(payload))}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsigned);
  signer.end();
  const sig = signer.sign(privateKey);
  return `${unsigned}.${base64Url(sig)}`;
}

async function createTestBillingHarness(options: {
  initialTimeMs?: number;
  razorpayConfigured?: boolean;
  webhookConfigured?: boolean;
  orderResponseBody?: unknown;
  orderResponseStatus?: number;
  firestoreDemoUsedForUid?: Record<string, boolean>;
} = {}) {
  let currentTimeMs = options.initialTimeMs ?? Date.parse('2027-01-02T00:00:00.000Z');
  const { publicPem, privateKey } = createTestKeyPair();

  const savedEnv = {
    RAZORPAY_KEY_ID: process.env.RAZORPAY_KEY_ID,
    RAZORPAY_KEY_SECRET: process.env.RAZORPAY_KEY_SECRET,
    RAZORPAY_WEBHOOK_SECRET: process.env.RAZORPAY_WEBHOOK_SECRET,
  };

  if (options.razorpayConfigured === false) {
    delete process.env.RAZORPAY_KEY_ID;
    delete process.env.RAZORPAY_KEY_SECRET;
  } else {
    process.env.RAZORPAY_KEY_ID = TEST_KEY_ID;
    process.env.RAZORPAY_KEY_SECRET = TEST_KEY_SECRET;
  }

  if (options.webhookConfigured === false) {
    delete process.env.RAZORPAY_WEBHOOK_SECRET;
  } else {
    process.env.RAZORPAY_WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;
  }

  const db = new InMemoryFirestoreDatabase();
  if (options.firestoreDemoUsedForUid) {
    for (const [uid, used] of Object.entries(options.firestoreDemoUsedForUid)) {
      if (used) {
        await db.createAdapter().setDoc(`users/${uid}/billingState/current`, {
          ownerId: uid,
          tier: 'FREE',
          billingMode: 'free',
          status: 'EXPIRED',
          demoUsed: true,
          subscription: null,
          createdAt: new Date(currentTimeMs).toISOString(),
          updatedAt: new Date(currentTimeMs).toISOString(),
        });
      }
    }
  }

  const store = new ServerPersistenceStore({
    adapter: db.createAdapter(),
    signingSecret: 'test-billing-signing-secret-123456',
    nowMs: () => currentTimeMs,
  });

  const tokenVerifier = createFirebaseTokenVerifier({
    projectId: TEST_PROJECT_ID,
    nowMs: () => currentTimeMs,
    fetchCerts: async () => ({
      certs: { 'kid-1': publicPem },
      maxAgeSeconds: 3600,
    }),
  });

  let orderCounter = 0;
  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('api.razorpay.com/v1/orders')) {
      orderCounter += 1;
      const status = options.orderResponseStatus ?? 200;
      const body =
        options.orderResponseBody ??
        ({
          id: `order_mock_${orderCounter}`,
          amount: 2000,
          currency: 'INR',
          receipt: init?.body ? JSON.parse(String(init.body)).receipt : `rcpt_${orderCounter}`,
        });
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`Unexpected fetch URL in test: ${url}`);
  };

  const prevGlobalFetch = globalThis.fetch;

  const app = express();
  app.use('/api/v1/plans/webhook', express.raw({ type: 'application/json', limit: '256kb' }));
  app.use(express.json({ limit: '256kb' }));
  app.use(
    '/api/v1/plans',
    createBillingRouter({
      store,
      tokenVerifier,
      fetchImpl: mockFetch,
    })
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const tokenFor = (uid: string, overrides: Partial<Parameters<typeof signTestIdToken>[1]> = {}) =>
    signTestIdToken(privateKey, {
      uid,
      nowSec: Math.floor(currentTimeMs / 1000),
      ...overrides,
    });

  const requestJson = async (
    route: string,
    opts: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {}
  ) => {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await prevGlobalFetch(`${baseUrl}${route}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json: json as Record<string, any> };
  };

  const sendRawWebhook = async (rawBody: string, signature?: string, eventId?: string) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (signature !== undefined) headers['x-razorpay-signature'] = signature;
    if (eventId !== undefined) headers['x-razorpay-event-id'] = eventId;
    const res = await prevGlobalFetch(`${baseUrl}/api/v1/plans/webhook`, {
      method: 'POST',
      headers,
      body: rawBody,
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json: json as Record<string, any> };
  };

  const cleanup = async () => {
    globalThis.fetch = prevGlobalFetch;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };

  return {
    db,
    store,
    tokenVerifier,
    tokenFor,
    requestJson,
    sendRawWebhook,
    advanceTimeMs: (ms: number) => {
      currentTimeMs += ms;
    },
    getCurrentTimeMs: () => currentTimeMs,
    cleanup,
  };
}

let activeCleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (activeCleanups.length > 0) {
    const fn = activeCleanups.pop();
    if (fn) await fn();
  }
});

describe('Firebase ID Token Verification', () => {
  it('accepts valid RS256 token and rejects expired, wrong audience, and tampered tokens', async () => {
    const h = await createTestBillingHarness();
    activeCleanups.push(h.cleanup);

    const validToken = h.tokenFor('user_alice');
    const verified = await h.tokenVerifier.verifyIdToken(validToken);
    assert.equal(verified.uid, 'user_alice');

    const expiredToken = h.tokenFor('user_alice', { expOffsetSec: -60 });
    await assert.rejects(() => h.tokenVerifier.verifyIdToken(expiredToken), /expired/i);

    const wrongAudToken = h.tokenFor('user_alice', { aud: 'other-project' });
    await assert.rejects(() => h.tokenVerifier.verifyIdToken(wrongAudToken), /mismatch/i);

    const tampered = `${validToken.slice(0, -4)}AAAA`;
    await assert.rejects(() => h.tokenVerifier.verifyIdToken(tampered), /signature/i);

    const badAlg = h.tokenFor('user_alice', { alg: 'HS256' });
    await assert.rejects(() => h.tokenVerifier.verifyIdToken(badAlg), /algorithm/i);
  });
});

describe('DEMO MODE (One-Time 30-Day Pro Access)', () => {
  it('rejects unauthenticated and invalid-token Demo activations', async () => {
    const h = await createTestBillingHarness();
    activeCleanups.push(h.cleanup);

    const noAuth = await h.requestJson('/api/v1/plans/demo/activate', { method: 'POST' });
    assert.equal(noAuth.status, 401);
    assert.equal(noAuth.json.code, 'AUTH_MISSING_TOKEN');

    const badAuth = await h.requestJson('/api/v1/plans/demo/activate', {
      method: 'POST',
      token: 'not.a.valid.jwt',
    });
    assert.equal(badAuth.status, 401);
  });

  it('activates Pro for 30 days with exact message, no Razorpay checkout, and signed receipt', async () => {
    const h = await createTestBillingHarness({ razorpayConfigured: false });
    activeCleanups.push(h.cleanup);

    const aliceToken = h.tokenFor('user_alice');
    const res = await h.requestJson('/api/v1/plans/demo/activate', {
      method: 'POST',
      token: aliceToken,
    });

    assert.equal(res.status, 200);
    assert.equal(res.json.message, DEMO_ACTIVATION_MESSAGE);
    assert.equal(res.json.checkoutRequired, false);
    assert.equal(res.json.demoActivation, true);
    assert.equal(res.json.currentTier, 'PRO');
    assert.equal(res.json.billingMode, 'demo');
    assert.equal(res.json.subscriptionStatus, 'ACTIVE');
    assert.equal(res.json.demoUsed, true);
    assert.equal(res.json.demoEligible, false);

    const expiresMs = Date.parse(res.json.subscription.expiresAt);
    assert.equal(expiresMs - h.getCurrentTimeMs(), SUBSCRIPTION_DURATION_MS);

    assert.equal('firestoreSync' in res.json, false);
    const historyEvent = res.json.history[0];
    assert.equal(historyEvent.ownerId, 'user_alice');
    assert.equal(historyEvent.eventType, 'DEMO_ACTIVATED');
    assert.equal(historyEvent.amountInr, 0);
    assert.equal(
      h.store.verifyReceipt({
        ownerId: historyEvent.ownerId,
        paymentMode: historyEvent.paymentMode,
        planTier: historyEvent.planTier,
        status: historyEvent.status,
        orderId: historyEvent.orderId,
        paymentId: historyEvent.paymentId,
        activatedAt: historyEvent.activatedAt,
        expiresAt: historyEvent.expiresAt,
        serverReceiptSig: historyEvent.serverReceiptSig,
      }),
      true
    );

    const persistedBilling = await h.db
      .createAdapter()
      .getDoc('users/user_alice/billingState/current');
    assert.equal(persistedBilling.exists, true);
    assert.equal(persistedBilling.data()?.demoUsed, true);
    assert.equal(persistedBilling.data()?.tier, 'PRO');

    // Tampered receipt must fail verification
    assert.equal(
      h.store.verifyReceipt({
        ownerId: 'user_alice',
        paymentMode: 'RAZORPAY',
        planTier: 'PRO',
        status: 'ACTIVE',
        orderId: historyEvent.orderId,
        paymentId: historyEvent.paymentId,
        activatedAt: historyEvent.activatedAt,
        expiresAt: historyEvent.expiresAt,
        serverReceiptSig: historyEvent.serverReceiptSig,
      }),
      false
    );
  });

  it('allows only one demo activation per account and isolates users', async () => {
    const h = await createTestBillingHarness();
    activeCleanups.push(h.cleanup);

    const alice = h.tokenFor('user_alice');
    const bob = h.tokenFor('user_bob');

    const firstAlice = await h.requestJson('/api/v1/plans/demo/activate', { method: 'POST', token: alice });
    assert.equal(firstAlice.status, 200);

    const secondAlice = await h.requestJson('/api/v1/plans/demo/activate', { method: 'POST', token: alice });
    assert.equal(secondAlice.status, 409);
    assert.equal(secondAlice.json.code, 'DEMO_ALREADY_USED');

    // Bob is unaffected and remains FREE until he activates his own demo
    const bobBefore = await h.requestJson('/api/v1/plans', { token: bob });
    assert.equal(bobBefore.json.currentTier, 'FREE');
    assert.equal(bobBefore.json.demoEligible, true);

    // Guest catalog also never leaks Alice's Pro access
    const guestPlans = await h.requestJson('/api/v1/plans');
    assert.equal(guestPlans.json.currentTier, 'FREE');
    assert.equal(guestPlans.json.authenticated, false);

    // Bob can activate his own 30-day demo independently
    const bobDemo = await h.requestJson('/api/v1/plans/upgrade', {
      method: 'POST',
      token: bob,
      body: { mode: 'demo' },
    });
    assert.equal(bobDemo.status, 200);
    assert.equal(bobDemo.json.message, DEMO_ACTIVATION_MESSAGE);
    assert.equal(bobDemo.json.currentTier, 'PRO');
  });

  it('automatically expires Demo Pro after 30 days and forbids re-activation', async () => {
    const h = await createTestBillingHarness();
    activeCleanups.push(h.cleanup);

    const alice = h.tokenFor('user_alice');
    const activated = await h.requestJson('/api/v1/plans/demo/activate', { method: 'POST', token: alice });
    assert.equal(activated.json.currentTier, 'PRO');

    // Fast-forward 30 days + 1 second
    h.advanceTimeMs(SUBSCRIPTION_DURATION_MS + 1000);

    const afterExpiry = await h.requestJson('/api/v1/plans', { token: h.tokenFor('user_alice') });
    assert.equal(afterExpiry.status, 200);
    assert.equal(afterExpiry.json.currentTier, 'FREE');
    assert.equal(afterExpiry.json.subscriptionStatus, 'EXPIRED');
    assert.equal(afterExpiry.json.demoUsed, true);
    assert.equal(afterExpiry.json.history[0].eventType, 'EXPIRED');

    // Cannot activate a second free demo after expiration
    const retry = await h.requestJson('/api/v1/plans/demo/activate', {
      method: 'POST',
      token: h.tokenFor('user_alice'),
    });
    assert.equal(retry.status, 409);
    assert.equal(retry.json.code, 'DEMO_ALREADY_USED');
  });

  it('honors persisted Firestore demoUsed flag across server restarts', async () => {
    const h = await createTestBillingHarness({
      firestoreDemoUsedForUid: { user_returning: true },
    });
    activeCleanups.push(h.cleanup);

    const retry = await h.requestJson('/api/v1/plans/demo/activate', {
      method: 'POST',
      token: h.tokenFor('user_returning'),
    });
    assert.equal(retry.status, 409);
    assert.equal(retry.json.code, 'DEMO_ALREADY_USED');
  });
});

describe('RAZORPAY MODE (Backend Verification, Ownership & Webhooks)', () => {
  it('requires authentication and refuses to silently grant Pro when unconfigured', async () => {
    const h = await createTestBillingHarness({ razorpayConfigured: false });
    activeCleanups.push(h.cleanup);

    const noAuth = await h.requestJson('/api/v1/plans/upgrade', { method: 'POST', body: { mode: 'razorpay' } });
    assert.equal(noAuth.status, 401);

    const alice = h.tokenFor('user_alice');
    const unconfigured = await h.requestJson('/api/v1/plans/upgrade', {
      method: 'POST',
      token: alice,
      body: { mode: 'razorpay' },
    });
    assert.equal(unconfigured.status, 503);
    assert.equal(unconfigured.json.code, 'RAZORPAY_NOT_CONFIGURED');

    const status = await h.requestJson('/api/v1/plans', { token: alice });
    assert.equal(status.json.currentTier, 'FREE');
  });

  it('binds orders to ownerUid, blocks cross-user claims, rejects bad signatures, and deduplicates payments', async () => {
    const h = await createTestBillingHarness();
    activeCleanups.push(h.cleanup);

    const alice = h.tokenFor('user_alice');
    const bob = h.tokenFor('user_bob');

    // Create order for Alice
    const orderRes = await h.requestJson('/api/v1/plans/upgrade', {
      method: 'POST',
      token: alice,
      body: { mode: 'razorpay' },
    });
    assert.equal(orderRes.status, 200);
    assert.equal(orderRes.json.checkoutRequired, true);
    const orderId = orderRes.json.orderId as string;
    const paymentId = 'pay_alice_001';
    const validSig = computeRazorpayPaymentSignature(orderId, paymentId, TEST_KEY_SECRET);

    // Unauthenticated verify fails
    const unauthVerify = await h.requestJson('/api/v1/plans/verify-payment', {
      method: 'POST',
      body: { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: validSig },
    });
    assert.equal(unauthVerify.status, 401);

    // Bob trying to claim Alice's order is rejected (403)
    const bobVerify = await h.requestJson('/api/v1/plans/verify-payment', {
      method: 'POST',
      token: bob,
      body: { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: validSig },
    });
    assert.equal(bobVerify.status, 403);
    assert.equal(bobVerify.json.code, 'ORDER_OWNER_MISMATCH');

    // Alice with forged signature fails (400) and stays FREE
    const badSigVerify = await h.requestJson('/api/v1/plans/verify-payment', {
      method: 'POST',
      token: alice,
      body: { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: '00'.repeat(32) },
    });
    assert.equal(badSigVerify.status, 400);
    assert.equal(badSigVerify.json.code, 'PAYMENT_VERIFICATION_FAILED');
    assert.equal((await h.requestJson('/api/v1/plans', { token: alice })).json.currentTier, 'FREE');

    // Alice with valid backend signature activates Pro
    const okVerify = await h.requestJson('/api/v1/plans/verify-payment', {
      method: 'POST',
      token: alice,
      body: { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: validSig },
    });
    assert.equal(okVerify.status, 200);
    assert.equal(okVerify.json.verified, true);
    assert.equal(okVerify.json.alreadyProcessed, false);
    assert.equal(okVerify.json.currentTier, 'PRO');
    assert.equal(okVerify.json.billingMode, 'razorpay');
    const firstExpiry = okVerify.json.subscription.expiresAt;

    // Duplicate payment verification is safe and does not double-extend
    const dupVerify = await h.requestJson('/api/v1/plans/verify-payment', {
      method: 'POST',
      token: alice,
      body: { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: validSig },
    });
    assert.equal(dupVerify.status, 200);
    assert.equal(dupVerify.json.alreadyProcessed, true);
    assert.equal(dupVerify.json.subscription.expiresAt, firstExpiry);
    assert.equal(dupVerify.json.history.length, 1);

    // Reusing the same paymentId on a second order is rejected (409)
    const secondOrder = await h.requestJson('/api/v1/plans/upgrade', {
      method: 'POST',
      token: alice,
      body: { mode: 'razorpay' },
    });
    const reusedSig = computeRazorpayPaymentSignature(secondOrder.json.orderId, paymentId, TEST_KEY_SECRET);
    const conflict = await h.requestJson('/api/v1/plans/verify-payment', {
      method: 'POST',
      token: alice,
      body: {
        razorpay_order_id: secondOrder.json.orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: reusedSig,
      },
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.json.code, 'PAYMENT_ID_CONFLICT');
  });

  it('rejects expired Razorpay orders and supports cancellation', async () => {
    const h = await createTestBillingHarness();
    activeCleanups.push(h.cleanup);

    const alice = h.tokenFor('user_alice');
    const orderRes = await h.requestJson('/api/v1/plans/upgrade', {
      method: 'POST',
      token: alice,
      body: { mode: 'razorpay' },
    });
    const orderId = orderRes.json.orderId;
    const paymentId = 'pay_expired_order';
    const sig = computeRazorpayPaymentSignature(orderId, paymentId, TEST_KEY_SECRET);

    // Advance past 2-hour order TTL
    h.advanceTimeMs(3 * 60 * 60 * 1000);
    const expiredOrderVerify = await h.requestJson('/api/v1/plans/verify-payment', {
      method: 'POST',
      token: h.tokenFor('user_alice'),
      body: { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: sig },
    });
    assert.equal(expiredOrderVerify.status, 400);
    assert.equal(expiredOrderVerify.json.code, 'ORDER_NOT_FOUND');

    // Activate demo then cancel — demoUsed must remain true
    const demo = await h.requestJson('/api/v1/plans/demo/activate', {
      method: 'POST',
      token: h.tokenFor('user_alice'),
    });
    assert.equal(demo.json.currentTier, 'PRO');

    const cancelled = await h.requestJson('/api/v1/plans/cancel', {
      method: 'POST',
      token: h.tokenFor('user_alice'),
    });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.json.currentTier, 'FREE');
    assert.equal(cancelled.json.subscriptionStatus, 'CANCELLED');
    assert.equal(cancelled.json.demoUsed, true);

    const demoAgain = await h.requestJson('/api/v1/plans/demo/activate', {
      method: 'POST',
      token: h.tokenFor('user_alice'),
    });
    assert.equal(demoAgain.status, 409);
  });

  it('verifies webhooks using raw request body, handles duplicates, refunds, and expiration', async () => {
    const h = await createTestBillingHarness();
    activeCleanups.push(h.cleanup);

    // Reject missing signature
    const missing = await h.sendRawWebhook('{"event":"payment.captured"}');
    assert.equal(missing.status, 400);

    // Reject tampered raw body (whitespace difference invalidates HMAC!)
    const rawPayload = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_wh_001',
            order_id: 'order_wh_001',
            amount: 2000,
            currency: 'INR',
            notes: { userId: 'user_charlie' },
          },
        },
      },
    });
    const validSig = computeRazorpayWebhookSignature(rawPayload, TEST_WEBHOOK_SECRET);
    const alteredWhitespace = ` ${rawPayload}`;
    const tampered = await h.sendRawWebhook(alteredWhitespace, validSig, 'evt_1');
    assert.equal(tampered.status, 400);
    assert.equal(tampered.json.code, 'WEBHOOK_SIGNATURE_INVALID');

    // Valid webhook activates Charlie
    const ok = await h.sendRawWebhook(rawPayload, validSig, 'evt_1');
    assert.equal(ok.status, 200);
    assert.equal(ok.json.activated, true);

    const charlieToken = h.tokenFor('user_charlie');
    const charlieStatus = await h.requestJson('/api/v1/plans', { token: charlieToken });
    assert.equal(charlieStatus.json.currentTier, 'PRO');
    assert.equal(charlieStatus.json.billingMode, 'razorpay');

    // Duplicate webhook delivery is safely ignored
    const dup = await h.sendRawWebhook(rawPayload, validSig, 'evt_1');
    assert.equal(dup.status, 200);
    assert.equal(dup.json.duplicate, true);
    assert.equal(
      (await h.requestJson('/api/v1/plans', { token: charlieToken })).json.history.length,
      1
    );

    // Webhook without ownerUid is ignored and never grants orphan Pro
    const orphanRaw = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_orphan',
            order_id: 'order_orphan',
            amount: 2000,
            currency: 'INR',
          },
        },
      },
    });
    const orphanRes = await h.sendRawWebhook(
      orphanRaw,
      computeRazorpayWebhookSignature(orphanRaw, TEST_WEBHOOK_SECRET),
      'evt_orphan'
    );
    assert.equal(orphanRes.status, 200);
    assert.equal(orphanRes.json.ignored, true);

    // Refund webhook cancels Charlie's Pro subscription
    const refundRaw = JSON.stringify({
      event: 'refund.processed',
      payload: {
        refund: { entity: { id: 'rfnd_1', payment_id: 'pay_wh_001', amount: 2000 } },
      },
    });
    const refundRes = await h.sendRawWebhook(
      refundRaw,
      computeRazorpayWebhookSignature(refundRaw, TEST_WEBHOOK_SECRET),
      'evt_refund_1'
    );
    assert.equal(refundRes.status, 200);
    assert.equal(refundRes.json.cancelled, true);
    assert.equal((await h.requestJson('/api/v1/plans', { token: charlieToken })).json.currentTier, 'FREE');
    assert.equal(
      (await h.requestJson('/api/v1/plans', { token: charlieToken })).json.subscriptionStatus,
      'CANCELLED'
    );

    // subscription.expired webhook marks EXPIRED
    const expireRaw = JSON.stringify({
      event: 'subscription.expired',
      payload: {
        subscription: { entity: { id: 'sub_1', notes: { userId: 'user_charlie' } } },
      },
    });
    const expireRes = await h.sendRawWebhook(
      expireRaw,
      computeRazorpayWebhookSignature(expireRaw, TEST_WEBHOOK_SECRET),
      'evt_exp_1'
    );
    assert.equal(expireRes.status, 200);
    assert.equal(expireRes.json.expired, true);
    assert.equal(
      (await h.requestJson('/api/v1/plans', { token: charlieToken })).json.subscriptionStatus,
      'EXPIRED'
    );
  });
});
