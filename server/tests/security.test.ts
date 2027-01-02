import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import express, { type Request, type Response } from 'express';
import { createFirebaseTokenVerifier, type VerifiedAuthUser } from '../ai/authVerifier';
import { createBillingRouter } from '../ai/billingRoutes';
import { SERVER_PLANS } from '../ai/plans';
import { RazorpayOrderStore, computeRazorpayWebhookSignature } from '../ai/razorpayBilling';
import { SecurityAuditLogger, redactSensitiveText } from '../ai/securityAudit';
import {
  apiNotFoundHandler,
  createRejectSpoofedFieldsMiddleware,
  createRequireAuthMiddleware,
  createSafeErrorHandler,
  getRequestId,
  getVerifiedAuthUser,
  requestContextMiddleware,
} from '../ai/securityMiddleware';
import { SubscriptionAuthority } from '../ai/subscriptionAuthority';
import {
  SlidingWindowRateLimiter,
  createPerUserRateLimitMiddleware,
  createRateLimitMiddleware,
} from '../middleware/rateLimiter';

const TEST_PROJECT_ID = 'test-nexora-security';
const TEST_WEBHOOK_SECRET = 'whsec_security_test_123456';

function base64Url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function createTestKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  return {
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKey,
  };
}

function signTestToken(
  privateKey: crypto.KeyObject,
  params: { uid: string; email?: string; nowSec: number; expOffsetSec?: number; kid?: string }
): string {
  const header = { alg: 'RS256', kid: params.kid ?? 'sec-kid-1', typ: 'JWT' };
  const payload = {
    aud: TEST_PROJECT_ID,
    iss: `https://securetoken.google.com/${TEST_PROJECT_ID}`,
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
  return `${unsigned}.${base64Url(signer.sign(privateKey))}`;
}

interface SecurityHarness {
  baseUrl: string;
  audit: SecurityAuditLogger;
  authority: SubscriptionAuthority;
  tokenFor: (uid: string, expOffsetSec?: number) => string;
  advanceMs: (deltaMs: number) => void;
  close: () => Promise<void>;
}

async function createSecurityHarness(options: { aiRateLimit?: number } = {}): Promise<SecurityHarness> {
  let currentTimeMs = Date.parse('2027-01-02T12:00:00.000Z');
  const { publicPem, privateKey } = createTestKeyPair();
  const savedWebhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
  process.env.RAZORPAY_WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;

  const audit = new SecurityAuditLogger({ emitToConsole: false });
  const authority = new SubscriptionAuthority({
    signingSecret: 'security-test-signing-secret-xyz',
    nowMs: () => currentTimeMs,
  });
  const orders = new RazorpayOrderStore({ nowMs: () => currentTimeMs });
  const verifier = createFirebaseTokenVerifier({
    projectId: TEST_PROJECT_ID,
    nowMs: () => currentTimeMs,
    fetchCerts: async () => ({
      certs: { 'sec-kid-1': publicPem },
      maxAgeSeconds: 3600,
    }),
  });

  const requireAuth = createRequireAuthMiddleware(verifier, audit);
  const rejectSpoofed = createRejectSpoofedFieldsMiddleware(audit);
  const publicRateLimiter = createRateLimitMiddleware(new SlidingWindowRateLimiter(120, 60_000));
  const aiRateLimiter = createPerUserRateLimitMiddleware(
    new SlidingWindowRateLimiter(options.aiRateLimit ?? 20, 60_000),
    (req, uid, retryAfterSeconds) => {
      audit.record({
        requestId: getRequestId(req),
        category: 'RATE_LIMIT',
        action: 'api.rate_limit_exceeded',
        outcome: 'DENIED',
        uid,
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 429,
        detail: `retry_after=${retryAfterSeconds}s`,
      });
    }
  );

  const profilesByUid = new Map<string, { id: string; fullName: string; theme: string }>();
  const getOrCreateProfile = (user: VerifiedAuthUser) => {
    const existing = profilesByUid.get(user.uid);
    if (existing) return existing;
    const created = { id: user.uid, fullName: user.name || 'User', theme: 'light' };
    profilesByUid.set(user.uid, created);
    return created;
  };

  const app = express();
  app.disable('x-powered-by');
  app.use(requestContextMiddleware);
  app.use('/api/v1/plans/webhook', express.raw({ type: 'application/json', limit: '64kb' }));
  app.use(express.json({ limit: '4kb' }));

  app.get('/api/v1/health', publicRateLimiter, (_req: Request, res: Response) => {
    res.json({ status: 'UP', uptimeSeconds: 1, healthyProviders: 1, totalProviders: 1 });
  });

  app.get('/api/v1/providers', publicRateLimiter, (_req: Request, res: Response) => {
    res.json({ providers: [{ id: 'gemini', status: 'HEALTHY' }] });
  });

  app.use(
    '/api/v1/plans',
    createBillingRouter({
      authority,
      orders,
      tokenVerifier: verifier,
      audit,
      getDailyUsage: (uid) =>
        uid ? authority.getDailyUsage(uid) : { used: 0, limit: SERVER_PLANS.FREE.dailyRequestsLimit },
    })
  );

  app.get('/api/v1/usage/summary', requireAuth, rejectSpoofed, (req: Request, res: Response) => {
    const user = getVerifiedAuthUser(req)!;
    res.json(authority.getUserUsageSummary(user.uid));
  });

  app.get('/api/v1/profile', requireAuth, rejectSpoofed, (req: Request, res: Response) => {
    const user = getVerifiedAuthUser(req)!;
    res.json({ ...getOrCreateProfile(user), plan: authority.getActivePlan(user.uid).tier });
  });

  app.put('/api/v1/profile', requireAuth, rejectSpoofed, (req: Request, res: Response) => {
    const user = getVerifiedAuthUser(req)!;
    const current = getOrCreateProfile(user);
    const body = (req.body ?? {}) as { fullName?: unknown; theme?: unknown };
    const updated = {
      ...current,
      fullName: typeof body.fullName === 'string' ? body.fullName : current.fullName,
      theme: typeof body.theme === 'string' ? body.theme : current.theme,
    };
    profilesByUid.set(user.uid, updated);
    res.json(updated);
  });

  app.delete('/api/v1/profile', requireAuth, rejectSpoofed, (req: Request, res: Response) => {
    const user = getVerifiedAuthUser(req)!;
    profilesByUid.delete(user.uid);
    res.json({ deleted: true });
  });

  app.post('/api/v1/arena/ask', requireAuth, rejectSpoofed, aiRateLimiter, (req: Request, res: Response) => {
    const user = getVerifiedAuthUser(req)!;
    try {
      const usage = authority.consumeDailyRequest(user.uid, 1);
      authority.recordUserUsage(user.uid, {
        provider: 'gemini',
        modelId: 'gemini-3.5-flash-lite',
        requestType: 'ARENA',
        outcome: 'SUCCESS',
        latencyMs: 50,
        inputTokens: 20,
        outputTokens: 30,
      });
      res.json({ ok: true, uid: user.uid, dailyUsed: usage.used, dailyLimit: usage.limit });
    } catch {
      res.status(429).json({ error: 'Daily quota reached', code: 'DAILY_QUOTA_EXCEEDED' });
    }
  });

  app.post('/api/v1/evaluations/judge', requireAuth, rejectSpoofed, aiRateLimiter, (req: Request, res: Response) => {
    const user = getVerifiedAuthUser(req)!;
    res.json({ ok: true, uid: user.uid, count: Array.isArray(req.body?.responses) ? req.body.responses.length : 0 });
  });

  app.post('/api/v1/documents/analyze', requireAuth, rejectSpoofed, aiRateLimiter, (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  app.post('/api/v1/media/tts', requireAuth, rejectSpoofed, aiRateLimiter, (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  app.post('/api/v1/media/image-generate', requireAuth, rejectSpoofed, aiRateLimiter, (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  app.post('/api/v1/media/image-search', requireAuth, rejectSpoofed, aiRateLimiter, (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  app.get('/api/v1/boom', () => {
    throw new Error('Sensitive DB path /srv/secret/key.pem failed');
  });

  app.use('/api/*', apiNotFoundHandler);
  app.use(createSafeErrorHandler(audit));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert(addr && typeof addr !== 'string');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    audit,
    authority,
    tokenFor: (uid: string, expOffsetSec = 3600) =>
      signTestToken(privateKey, { uid, nowSec: Math.floor(currentTimeMs / 1000), expOffsetSec }),
    advanceMs: (deltaMs: number) => {
      currentTimeMs += deltaMs;
    },
    close: async () => {
      if (savedWebhookSecret === undefined) delete process.env.RAZORPAY_WEBHOOK_SECRET;
      else process.env.RAZORPAY_WEBHOOK_SECRET = savedWebhookSecret;
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    },
  };
}

let activeHarness: SecurityHarness | null = null;
afterEach(async () => {
  if (activeHarness) {
    await activeHarness.close();
    activeHarness = null;
  }
});

describe('Backend security controls', () => {
  it('keeps public endpoints accessible without login, leaks zero user data, and sets security headers', async () => {
    activeHarness = await createSecurityHarness();
    const healthRes = await fetch(`${activeHarness.baseUrl}/api/v1/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(healthRes.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.equal(healthRes.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.equal(healthRes.headers.get('x-frame-options'), null);
    assert.ok(healthRes.headers.get('x-request-id'));
    const healthBody = (await healthRes.json()) as Record<string, unknown>;
    assert.equal(healthBody.status, 'UP');
    assert.equal('usage' in healthBody, false);

    const providersRes = await fetch(`${activeHarness.baseUrl}/api/v1/providers`);
    assert.equal(providersRes.status, 200);
    const providersBody = (await providersRes.json()) as Record<string, unknown>;
    assert.equal('usage' in providersBody, false);

    const plansRes = await fetch(`${activeHarness.baseUrl}/api/v1/plans`);
    assert.equal(plansRes.status, 200);
    const plansBody = (await plansRes.json()) as {
      authenticated: boolean;
      currentTier: string;
      history: unknown[];
      demoEligible: boolean;
    };
    assert.equal(plansBody.authenticated, false);
    assert.equal(plansBody.currentTier, 'FREE');
    assert.equal(plansBody.demoEligible, false);
    assert.deepEqual(plansBody.history, []);
  });

  it('rejects missing, invalid, and expired tokens across all protected endpoints and logs audit events', async () => {
    activeHarness = await createSecurityHarness();
    const expiredToken = activeHarness.tokenFor('user_a', -120);
    const badToken = 'not-a-valid-jwt-token';

    const targets: Array<{ method: string; path: string; body?: unknown }> = [
      { method: 'GET', path: '/api/v1/usage/summary' },
      { method: 'GET', path: '/api/v1/profile' },
      { method: 'PUT', path: '/api/v1/profile', body: { fullName: 'X' } },
      { method: 'POST', path: '/api/v1/arena/ask', body: { prompt: 'hi' } },
      { method: 'POST', path: '/api/v1/documents/analyze', body: { textContent: 'doc' } },
      { method: 'POST', path: '/api/v1/media/tts', body: { text: 'hello' } },
      { method: 'POST', path: '/api/v1/media/image-generate', body: { prompt: 'cat' } },
      { method: 'POST', path: '/api/v1/media/image-search', body: { query: 'cat' } },
      { method: 'POST', path: '/api/v1/plans/demo/activate' },
    ];

    for (const target of targets) {
      const reqHeaders: Record<string, string> = {};
      if (target.body) reqHeaders['Content-Type'] = 'application/json';
      const noAuth: globalThis.Response = await fetch(`${activeHarness.baseUrl}${target.path}`, {
        method: target.method,
        headers: Object.keys(reqHeaders).length ? reqHeaders : undefined,
        body: target.body ? JSON.stringify(target.body) : undefined,
      });
      assert.equal(noAuth.status, 401, `${target.method} ${target.path} must require auth`);

      const authHeaders: Record<string, string> = { Authorization: `Bearer ${badToken}` };
      if (target.body) authHeaders['Content-Type'] = 'application/json';
      const withBad: globalThis.Response = await fetch(`${activeHarness.baseUrl}${target.path}`, {
        method: target.method,
        headers: authHeaders,
        body: target.body ? JSON.stringify(target.body) : undefined,
      });
      assert.equal(withBad.status, 401, `${target.method} ${target.path} must reject invalid token`);
    }

    const withExpired = await fetch(`${activeHarness.baseUrl}/api/v1/arena/ask`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${expiredToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ prompt: 'hi' }),
    });
    assert.equal(withExpired.status, 401);

    const authDenials = activeHarness.audit
      .getRecentEvents(100)
      .filter((e) => e.category === 'AUTH' && e.outcome === 'DENIED');
    assert.ok(authDenials.length >= targets.length);
  });

  it('rejects spoofed identity headers, privilege body fields, and prototype pollution payloads', async () => {
    activeHarness = await createSecurityHarness();
    const token = activeHarness.tokenFor('user_alice');

    const headerAttackGet = await fetch(`${activeHarness.baseUrl}/api/v1/profile`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'x-user-id': 'user_victim',
      },
    });
    assert.equal(headerAttackGet.status, 403);

    const headerAttackPlan = await fetch(`${activeHarness.baseUrl}/api/v1/arena/ask`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'x-plan-tier': 'PRO',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ prompt: 'hello' }),
    });
    assert.equal(headerAttackPlan.status, 403);

    const spoofedBody = await fetch(`${activeHarness.baseUrl}/api/v1/arena/ask`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'hello', userId: 'victim', planTier: 'PRO', dailyUsed: 0 }),
    });
    assert.equal(spoofedBody.status, 403);

    const nestedSpoof = await fetch(`${activeHarness.baseUrl}/api/v1/evaluations/judge`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question: 'compare',
        responses: [{ modelId: 'm1', status: 'SUCCESS', text: 'ok', subscriptionStatus: 'ACTIVE' }],
      }),
    });
    assert.equal(nestedSpoof.status, 403);

    const protoAttack = await fetch(`${activeHarness.baseUrl}/api/v1/arena/ask`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: '{"prompt":"hello","__proto__":{"isAdmin":true}}',
    });
    assert.equal(protoAttack.status, 400);

    const legitimateJudge = await fetch(`${activeHarness.baseUrl}/api/v1/evaluations/judge`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question: 'compare',
        responses: [
          {
            modelId: 'gemini-3.5-flash-lite',
            provider: 'gemini',
            modelDisplayName: 'Gemini',
            status: 'SUCCESS',
            text: 'Answer text',
            latencyMs: 120,
            inputTokens: 10,
            outputTokens: 20,
          },
        ],
      }),
    });
    assert.equal(legitimateJudge.status, 200);

    const billingSpoof = await fetch(`${activeHarness.baseUrl}/api/v1/plans/demo/activate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ownerId: 'someone_else', demoUsed: false }),
    });
    assert.equal(billingSpoof.status, 403);

    // Webhook must still allow Razorpay notes.userId payloads when HMAC-signed
    const whPayload = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_wh_sec_1',
            order_id: 'order_wh_sec_1',
            amount: 2000,
            currency: 'INR',
            notes: { userId: 'user_alice' },
          },
        },
      },
    });
    const whSig = computeRazorpayWebhookSignature(whPayload, TEST_WEBHOOK_SECRET);
    const whRes = await fetch(`${activeHarness.baseUrl}/api/v1/plans/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-razorpay-signature': whSig,
      },
      body: whPayload,
    });
    assert.equal(whRes.status, 200);
    const whJson = (await whRes.json()) as { activated?: boolean };
    assert.equal(whJson.activated, true);
  });

  it('isolates profiles, usage logs, daily quotas, and rate limits strictly per verified user', async () => {
    activeHarness = await createSecurityHarness({ aiRateLimit: 25 });
    const tokenA = activeHarness.tokenFor('user_alpha');
    const tokenB = activeHarness.tokenFor('user_beta');

    // User A updates own profile and deletes it; User B remains unaffected
    await fetch(`${activeHarness.baseUrl}/api/v1/profile`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Alpha Name', theme: 'dark' }),
    });
    await fetch(`${activeHarness.baseUrl}/api/v1/profile`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${tokenB}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Beta Name', theme: 'light' }),
    });
    await fetch(`${activeHarness.baseUrl}/api/v1/profile`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmed: true }),
    });

    const profileB = (await (
      await fetch(`${activeHarness.baseUrl}/api/v1/profile`, {
        headers: { Authorization: `Bearer ${tokenB}` },
      })
    ).json()) as { id: string; fullName: string; theme: string };
    assert.equal(profileB.id, 'user_beta');
    assert.equal(profileB.fullName, 'Beta Name');
    assert.equal(profileB.theme, 'light');

    // User A exhausts Free daily quota (20); User B still has full 20 remaining
    for (let i = 0; i < SERVER_PLANS.FREE.dailyRequestsLimit; i++) {
      const r: globalThis.Response = await fetch(`${activeHarness.baseUrl}/api/v1/arena/ask`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: `q${i}` }),
      });
      assert.equal(r.status, 200);
    }
    const overQuotaA = await fetch(`${activeHarness.baseUrl}/api/v1/arena/ask`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'overflow' }),
    });
    assert.equal(overQuotaA.status, 429);

    const summaryB = (await (
      await fetch(`${activeHarness.baseUrl}/api/v1/usage/summary`, {
        headers: { Authorization: `Bearer ${tokenB}` },
      })
    ).json()) as { dailyUsed: number; dailyLimit: number; totalCalls: number };
    assert.equal(summaryB.dailyUsed, 0);
    assert.equal(summaryB.totalCalls, 0);
    assert.equal(summaryB.dailyLimit, SERVER_PLANS.FREE.dailyRequestsLimit);

    // UTC day rollover resets User A's daily count cleanly
    activeHarness.advanceMs(24 * 60 * 60 * 1000);
    assert.equal(activeHarness.authority.getDailyUsage('user_alpha').used, 0);
  });

  it('enforces per-user sliding-window rate limits without throttling other users', async () => {
    activeHarness = await createSecurityHarness({ aiRateLimit: 2 });
    const tokenA = activeHarness.tokenFor('rate_a');
    const tokenB = activeHarness.tokenFor('rate_b');

    const a1 = await fetch(`${activeHarness.baseUrl}/api/v1/arena/ask`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '1' }),
    });
    const a2 = await fetch(`${activeHarness.baseUrl}/api/v1/arena/ask`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '2' }),
    });
    const a3 = await fetch(`${activeHarness.baseUrl}/api/v1/arena/ask`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '3' }),
    });
    assert.equal(a1.status, 200);
    assert.equal(a2.status, 200);
    assert.equal(a3.status, 429);
    assert.ok(Number(a3.headers.get('retry-after')) >= 1);
    assert.equal(a3.headers.get('x-ratelimit-remaining'), '0');

    const b1 = await fetch(`${activeHarness.baseUrl}/api/v1/arena/ask`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenB}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'b1' }),
    });
    assert.equal(b1.status, 200);
  });

  it('returns safe JSON errors for malformed JSON, oversized payloads, unknown routes, and unhandled exceptions', async () => {
    activeHarness = await createSecurityHarness();
    const token = activeHarness.tokenFor('err_user');

    const badJson = await fetch(`${activeHarness.baseUrl}/api/v1/arena/ask`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    assert.equal(badJson.status, 400);
    const badJsonBody = (await badJson.json()) as { code: string; requestId: string };
    assert.equal(badJsonBody.code, 'INVALID_JSON');
    assert.ok(badJsonBody.requestId);

    const tooLarge = await fetch(`${activeHarness.baseUrl}/api/v1/arena/ask`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'a'.repeat(10_000) }),
    });
    assert.equal(tooLarge.status, 413);
    const tooLargeBody = (await tooLarge.json()) as { code: string };
    assert.equal(tooLargeBody.code, 'PAYLOAD_TOO_LARGE');

    const notFound = await fetch(`${activeHarness.baseUrl}/api/v1/does-not-exist`);
    assert.equal(notFound.status, 404);
    const notFoundBody = (await notFound.json()) as { code: string };
    assert.equal(notFoundBody.code, 'NOT_FOUND');

    const boom = await fetch(`${activeHarness.baseUrl}/api/v1/boom`);
    assert.equal(boom.status, 500);
    const boomText = await boom.text();
    assert.equal(boomText.includes('secret/key.pem'), false);
    assert.equal(boomText.includes('Error:'), false);
    const boomBody = JSON.parse(boomText) as { code: string; requestId: string };
    assert.equal(boomBody.code, 'INTERNAL_ERROR');
    assert.ok(boomBody.requestId);
  });

  it('redacts sensitive secrets from audit log details', () => {
    const raw =
      'Bearer eyJhbGciOi.abc.def AIzaSyDummyKey1234567890 sk-proj1234567890abcdef gsk_1234567890abcdef rzp_live_9876543210 ghp_1234567890abcdef -----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----';
    const clean = redactSensitiveText(raw) ?? '';
    assert.equal(clean.includes('eyJhbGciOi'), false);
    assert.equal(clean.includes('AIzaSy'), false);
    assert.equal(clean.includes('sk-proj'), false);
    assert.equal(clean.includes('gsk_1234'), false);
    assert.equal(clean.includes('rzp_live_'), false);
    assert.equal(clean.includes('ghp_1234'), false);
    assert.equal(clean.includes('MIIE'), false);
    assert.ok(clean.includes('Bearer [redacted]'));
    assert.ok(clean.includes('[pem-redacted]'));
  });
});
