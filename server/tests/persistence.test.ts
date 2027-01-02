import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  InMemoryFirestoreDatabase,
  ServerPersistenceStore,
  parseServiceAccountJson,
  readFirebaseAppletConfig,
} from '../ai/firestorePersistence';
import { SERVER_PLANS } from '../ai/plans';
import { DEMO_ACTIVATION_MESSAGE } from '../ai/subscriptionAuthority';

const SIGNING_SECRET = 'restart-test-signing-secret-abcdef';

describe('Firestore Server Persistence & Restart Survival', () => {
  it('preserves Pro subscription, demoUsed, profile, usage, logs, orders, payments, and webhook dedup across full server restarts', async () => {
    const sharedDb = new InMemoryFirestoreDatabase();
    let nowMs = Date.parse('2027-01-02T10:00:00.000Z');

    // --- Process instance #1 (before restart) ---
    const server1 = new ServerPersistenceStore({
      adapter: sharedDb.createAdapter(),
      signingSecret: SIGNING_SECRET,
      nowMs: () => nowMs,
    });

    // Activate Demo Pro for Alice
    const demo = await server1.activateDemo('alice_uid');
    assert.equal(demo.message, DEMO_ACTIVATION_MESSAGE);
    assert.equal(demo.snapshot.currentTier, 'PRO');
    assert.equal(demo.snapshot.demoUsed, true);

    // Update profile for Alice
    const profile1 = await server1.updateProfile(
      { uid: 'alice_uid', name: 'Alice', email: 'alice@example.com' },
      { fullName: 'Alice Persistent', theme: 'dark', defaultTaskCategory: 'coding' }
    );
    assert.equal(profile1.plan, 'PRO');

    // Consume daily requests & media quotas and write usage log
    await server1.consumeDailyRequest('alice_uid', 3);
    await server1.consumeMedia('alice_uid', 'tts');
    await server1.consumeMedia('alice_uid', 'imageGen');
    await server1.recordUserUsage('alice_uid', {
      provider: 'gemini',
      modelId: 'gemini-3.5-flash-lite',
      requestType: 'ARENA',
      outcome: 'SUCCESS',
      latencyMs: 140,
      inputTokens: 50,
      outputTokens: 120,
    });

    // Register a Razorpay order & settle a verified payment with webhook event for Bob
    await server1.registerRazorpayOrder({
      orderId: 'order_persist_bob_1',
      ownerUid: 'bob_uid',
      amountPaise: SERVER_PLANS.PRO.amountPaise,
      currency: 'INR',
      receipt: 'rcpt_bob_1',
    });
    const settled = await server1.settleRazorpayPayment({
      uid: 'bob_uid',
      orderId: 'order_persist_bob_1',
      paymentId: 'pay_persist_bob_1',
      amountPaise: SERVER_PLANS.PRO.amountPaise,
      currency: 'INR',
      webhookEvent: { eventKey: 'hdr:evt_bob_captured_1', eventName: 'payment.captured' },
    });
    assert.equal(settled.snapshot.currentTier, 'PRO');
    assert.equal(settled.alreadyProcessed, false);

    // Also register a second pending order for Bob to confirm unpaid orders survive restart
    await server1.registerRazorpayOrder({
      orderId: 'order_pending_bob_2',
      ownerUid: 'bob_uid',
      amountPaise: SERVER_PLANS.PRO.amountPaise,
      currency: 'INR',
      receipt: 'rcpt_bob_2',
    });

    // --- Simulate full server restart: discard server1 completely, spin up server2 on the same Firestore DB ---
    const server2 = new ServerPersistenceStore({
      adapter: sharedDb.createAdapter(),
      signingSecret: SIGNING_SECRET,
      nowMs: () => nowMs,
    });

    // Alice's Pro access, history, and one-time demoUsed flag survive restart
    const aliceSnap = await server2.getSnapshot('alice_uid');
    assert.equal(aliceSnap.currentTier, 'PRO');
    assert.equal(aliceSnap.billingMode, 'demo');
    assert.equal(aliceSnap.demoUsed, true);
    assert.equal(aliceSnap.history.length, 1);
    assert.equal(aliceSnap.history[0].eventType, 'DEMO_ACTIVATED');

    await assert.rejects(() => server2.activateDemo('alice_uid'), /DEMO_ALREADY_USED/);

    // Alice's profile survives restart
    const aliceProfile = await server2.getOrCreateProfile({ uid: 'alice_uid' });
    assert.equal(aliceProfile.fullName, 'Alice Persistent');
    assert.equal(aliceProfile.theme, 'dark');
    assert.equal(aliceProfile.defaultTaskCategory, 'coding');
    assert.equal(aliceProfile.plan, 'PRO');

    // Alice's daily usage, media usage, and usage logs survive restart
    const aliceUsage = await server2.getDailyUsage('alice_uid');
    assert.equal(aliceUsage.used, 3);
    assert.equal(aliceUsage.limit, SERVER_PLANS.PRO.dailyRequestsLimit);
    const aliceSummary = await server2.getUserUsageSummary('alice_uid');
    assert.equal(aliceSummary.dailyUsed, 3);
    assert.equal(aliceSummary.totalCalls, 1);
    assert.equal(aliceSummary.mediaUsage.ttsUsed, 1);
    assert.equal(aliceSummary.mediaUsage.imageGenUsed, 1);
    assert.equal(aliceSummary.totalOutputTokens, 120);

    // Bob's paid Razorpay order, Pro subscription, pending order, and payment conflict check survive restart
    const bobSnap = await server2.getSnapshot('bob_uid');
    assert.equal(bobSnap.currentTier, 'PRO');
    assert.equal(bobSnap.billingMode, 'razorpay');
    assert.equal(bobSnap.history[0].orderId, 'order_persist_bob_1');

    const pendingOrder = await server2.getRazorpayOrder('order_pending_bob_2');
    assert.ok(pendingOrder);
    assert.equal(pendingOrder.ownerUid, 'bob_uid');
    assert.equal(pendingOrder.status, 'created');

    // Reusing Bob's paymentId on the pending order is still rejected after restart
    await assert.rejects(
      () =>
        server2.settleRazorpayPayment({
          uid: 'bob_uid',
          orderId: 'order_pending_bob_2',
          paymentId: 'pay_persist_bob_1',
          amountPaise: SERVER_PLANS.PRO.amountPaise,
          currency: 'INR',
        }),
      /PAYMENT_ID_CONFLICT/
    );

    // Replaying the same webhook event after restart is detected as duplicate
    const dupWebhook = await server2.settleRazorpayPayment({
      uid: 'bob_uid',
      orderId: 'order_persist_bob_1',
      paymentId: 'pay_persist_bob_1',
      amountPaise: SERVER_PLANS.PRO.amountPaise,
      currency: 'INR',
      webhookEvent: { eventKey: 'hdr:evt_bob_captured_1', eventName: 'payment.captured' },
    });
    assert.equal(dupWebhook.duplicateWebhook, true);
    assert.equal(dupWebhook.alreadyProcessed, true);
    assert.equal((await server2.getSnapshot('bob_uid')).history.length, 1);
  });

  it('enforces atomic quota and single-demo invariants under concurrent transactions', async () => {
    const db = new InMemoryFirestoreDatabase();
    const store = new ServerPersistenceStore({
      adapter: db.createAdapter(),
      signingSecret: SIGNING_SECRET,
      nowMs: () => Date.parse('2027-01-02T12:00:00.000Z'),
    });

    // 25 concurrent daily requests on FREE tier (limit = 20) -> exactly 20 succeed, 5 denied
    const quotaResults = await Promise.allSettled(
      Array.from({ length: 25 }, () => store.consumeDailyRequest('race_user', 1))
    );
    const quotaSucceeded = quotaResults.filter((r) => r.status === 'fulfilled').length;
    const quotaFailed = quotaResults.filter((r) => r.status === 'rejected').length;
    assert.equal(quotaSucceeded, SERVER_PLANS.FREE.dailyRequestsLimit);
    assert.equal(quotaFailed, 5);
    assert.equal((await store.getDailyUsage('race_user')).used, SERVER_PLANS.FREE.dailyRequestsLimit);

    // 6 concurrent Demo Pro activations -> exactly 1 succeeds, 5 rejected with DEMO_ALREADY_USED
    const demoResults = await Promise.allSettled(
      Array.from({ length: 6 }, () => store.activateDemo('demo_race_user'))
    );
    const demoSucceeded = demoResults.filter((r) => r.status === 'fulfilled').length;
    const demoRejected = demoResults.filter((r) => r.status === 'rejected');
    assert.equal(demoSucceeded, 1);
    assert.equal(demoRejected.length, 5);
    for (const rej of demoRejected) {
      assert.match(String(rej.reason), /DEMO_ALREADY_USED/);
    }
  });

  it('enforces Firestore read-before-write transaction invariant', async () => {
    const db = new InMemoryFirestoreDatabase();
    const adapter = db.createAdapter();
    await assert.rejects(
      () =>
        adapter.runTransaction(async (tx) => {
          tx.set('users/u1/billingState/current', { tier: 'PRO' });
          await tx.get('users/u1/usageState/current');
        }),
      /FIRESTORE_TX_READ_AFTER_WRITE/
    );
  });

  it('parses FIREBASE_SERVICE_ACCOUNT_JSON safely and reads database ID from firebase-applet-config.json', () => {
    const validRaw = JSON.stringify({
      project_id: 'demo-proj-123',
      client_email: 'server@demo-proj-123.iam.gserviceaccount.com',
      private_key: '-----BEGIN PRIVATE KEY-----\\nMIIE\\n-----END PRIVATE KEY-----\\n',
    });
    const parsed = parseServiceAccountJson(`'${validRaw}'`);
    assert.equal(parsed.project_id, 'demo-proj-123');
    assert.equal(parsed.clientEmail, 'server@demo-proj-123.iam.gserviceaccount.com');
    assert.ok(parsed.privateKey?.includes('\nMIIE\n'));

    assert.throws(
      () =>
        parseServiceAccountJson(
          JSON.stringify({ project_id: 'only-id', client_email: '', private_key: '' })
        ),
      /INVALID_FIREBASE_SERVICE_ACCOUNT_JSON/
    );

    const cfg = readFirebaseAppletConfig();
    assert.ok(cfg.firestoreDatabaseId.length > 0);
  });
});
