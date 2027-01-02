import crypto from 'node:crypto';
import express, { type Request, type Response, type Router } from 'express';
import {
  AuthVerificationError,
  defaultFirebaseTokenVerifier,
  extractBearerToken,
  readConfiguredFirebaseProjectId,
  verifyOptionalAuthUser,
  type FirebaseTokenVerifier,
  type VerifiedAuthUser,
} from './authVerifier';
import { SERVER_PLANS } from './plans';
import {
  RazorpayOrderStore,
  formatRazorpayOrderError,
  getRazorpayKeyMode,
  readEnvSecret,
  verifyRazorpayPaymentSignature,
  verifyRazorpayWebhookSignature,
} from './razorpayBilling';
import {
  SubscriptionAuthority,
  fetchUserDemoUsedFromFirestore,
} from './subscriptionAuthority';
import { defaultAuditLogger, type SecurityAuditLogger } from './securityAudit';
import {
  createRejectSpoofedFieldsMiddleware,
  createRequireAuthMiddleware,
  getRequestId,
  getVerifiedAuthUser,
} from './securityMiddleware';
import {
  SlidingWindowRateLimiter,
  createPerUserRateLimitMiddleware,
  createRateLimitMiddleware,
} from '../middleware/rateLimiter';
import fs from 'node:fs';
import path from 'node:path';

export interface BillingRouterDeps {
  authority: SubscriptionAuthority;
  orders: RazorpayOrderStore;
  tokenVerifier?: FirebaseTokenVerifier;
  audit?: SecurityAuditLogger;
  fetchImpl?: typeof fetch;
  getDailyUsage?: (uid?: string) => { used: number; limit: number };
  onPlanTierChanged?: (uid: string, tier: 'FREE' | 'PRO', dailyLimit: number) => void;
  firestoreConfig?: { projectId: string; databaseId: string };
}

function readDefaultFirestoreConfig(): { projectId: string; databaseId: string } {
  const projectId = readConfiguredFirebaseProjectId();
  let databaseId = (process.env.FIREBASE_DATABASE_ID ?? '').trim();
  if (!databaseId) {
    try {
      const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
      const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
        firestoreDatabaseId?: unknown;
      };
      if (typeof raw.firestoreDatabaseId === 'string') {
        databaseId = raw.firestoreDatabaseId.trim();
      }
    } catch {
      // Optional in isolated test environments
    }
  }
  return { projectId, databaseId };
}

function isRazorpayConfigured(): boolean {
  return Boolean(readEnvSecret('RAZORPAY_KEY_ID') && readEnvSecret('RAZORPAY_KEY_SECRET'));
}

function isWebhookConfigured(): boolean {
  return Boolean(readEnvSecret('RAZORPAY_WEBHOOK_SECRET'));
}

function buildWebhookEventKey(
  headerEventId: unknown,
  eventName: string,
  entityId: string,
  rawBody: Buffer
): string {
  if (typeof headerEventId === 'string' && headerEventId.trim()) {
    return `hdr:${headerEventId.trim().slice(0, 160)}`;
  }
  if (eventName && entityId) {
    return `ent:${eventName}:${entityId}`;
  }
  const digest = crypto.createHash('sha256').update(rawBody).digest('hex');
  return `hash:${digest}`;
}

export function createBillingRouter(deps: BillingRouterDeps): Router {
  const router = express.Router();
  const tokenVerifier = deps.tokenVerifier ?? defaultFirebaseTokenVerifier;
  const audit = deps.audit ?? defaultAuditLogger;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const firestoreConfig = deps.firestoreConfig ?? readDefaultFirestoreConfig();

  const onRateLimitDenied = (req: Request, uid: string, retryAfterSeconds: number) => {
    audit.record({
      requestId: getRequestId(req),
      category: 'RATE_LIMIT',
      action: 'billing.rate_limit_exceeded',
      outcome: 'DENIED',
      uid,
      method: req.method,
      path: req.originalUrl || req.path,
      statusCode: 429,
      detail: `retry_after=${retryAfterSeconds}s`,
    });
  };

  const requireAuthMiddleware = createRequireAuthMiddleware(tokenVerifier, audit);
  const rejectSpoofed = createRejectSpoofedFieldsMiddleware(audit);
  const publicRateLimiter = createRateLimitMiddleware(new SlidingWindowRateLimiter(120, 60_000));
  const historyRateLimiter = createPerUserRateLimitMiddleware(
    new SlidingWindowRateLimiter(60, 60_000),
    onRateLimitDenied
  );
  const mutationRateLimiter = createPerUserRateLimitMiddleware(
    new SlidingWindowRateLimiter(12, 60_000),
    onRateLimitDenied
  );

  const requireAuth = async (req: Request, res: Response): Promise<VerifiedAuthUser | null> => {
    const existing = getVerifiedAuthUser(req);
    if (existing) return existing;
    try {
      return await tokenVerifier.verifyAuthorizationHeader(req.headers.authorization);
    } catch (err) {
      if (err instanceof AuthVerificationError) {
        audit.record({
          requestId: getRequestId(req),
          category: 'AUTH',
          action: `auth.${err.code.toLowerCase()}`,
          outcome: 'DENIED',
          method: req.method,
          path: req.originalUrl || req.path,
          statusCode: err.status,
          detail: err.code,
        });
        res.status(err.status).json({ error: err.message, code: err.code });
        return null;
      }
      audit.record({
        requestId: getRequestId(req),
        category: 'AUTH',
        action: 'auth.invalid_token',
        outcome: 'DENIED',
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 401,
      });
      res.status(401).json({ error: 'Authentication required.', code: 'AUTH_INVALID_TOKEN' });
      return null;
    }
  };

  const syncDemoFlagFromFirestoreIfNeeded = async (uid: string, req: Request) => {
    if (deps.authority.hasUsedDemo(uid)) return;
    const rawToken = extractBearerToken(req.headers.authorization);
    if (!rawToken || !firestoreConfig.projectId || !firestoreConfig.databaseId) return;
    const remote = await fetchUserDemoUsedFromFirestore({
      projectId: firestoreConfig.projectId,
      databaseId: firestoreConfig.databaseId,
      uid,
      idToken: rawToken,
    });
    if (remote?.demoUsed) {
      deps.authority.markDemoUsed(uid, {
        activatedAt: remote.demoActivatedAt,
        expiresAt: remote.demoExpiresAt,
      });
    }
  };

  const handleDemoActivation = async (req: Request, res: Response) => {
    const authUser = await requireAuth(req, res);
    if (!authUser) return;

    await syncDemoFlagFromFirestoreIfNeeded(authUser.uid, req);

    try {
      const result = deps.authority.activateDemo(authUser.uid);
      deps.onPlanTierChanged?.(
        authUser.uid,
        result.snapshot.currentTier,
        result.snapshot.activePlan.dailyRequestsLimit
      );
      audit.record({
        requestId: getRequestId(req),
        category: 'BILLING',
        action: 'billing.demo_activated',
        outcome: 'SUCCESS',
        uid: authUser.uid,
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 200,
      });
      res.json({
        upgraded: true,
        demoActivation: true,
        previewActivation: true,
        checkoutRequired: false,
        authenticated: true,
        currentTier: result.snapshot.currentTier,
        billingMode: result.snapshot.billingMode,
        subscriptionStatus: result.snapshot.subscriptionStatus,
        demoUsed: result.snapshot.demoUsed,
        demoEligible: result.snapshot.demoEligible,
        subscription: result.snapshot.subscription,
        activePlan: result.snapshot.activePlan,
        history: result.snapshot.history,
        usage:
          deps.getDailyUsage?.(authUser.uid) ?? {
            used: 0,
            limit: result.snapshot.activePlan.dailyRequestsLimit,
          },
        mediaUsage: result.snapshot.mediaUsage,
        firestoreSync: result.syncPayload,
        message: result.message,
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'DEMO_ALREADY_USED') {
        audit.record({
          requestId: getRequestId(req),
          category: 'BILLING',
          action: 'billing.demo_duplicate_denied',
          outcome: 'DENIED',
          uid: authUser.uid,
          method: req.method,
          path: req.originalUrl || req.path,
          statusCode: 409,
        });
        res.status(409).json({
          error:
            'Your account has already used its one-time 30-day free Demo Pro activation. Upgrade via Razorpay (₹20/month INR) to continue Pro access.',
          code: 'DEMO_ALREADY_USED',
        });
        return;
      }
      audit.record({
        requestId: getRequestId(req),
        category: 'BILLING',
        action: 'billing.demo_failed',
        outcome: 'ERROR',
        uid: authUser.uid,
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 500,
      });
      res.status(500).json({ error: 'Unable to activate demo Pro subscription.' });
    }
  };

  // GET /api/v1/plans — Public catalog when signed out; authoritative user state when signed in
  router.get('/', publicRateLimiter, rejectSpoofed, async (req: Request, res: Response) => {
    let authUser: VerifiedAuthUser | null = null;
    try {
      authUser = await verifyOptionalAuthUser(req.headers.authorization, tokenVerifier);
    } catch (err) {
      const code = err instanceof AuthVerificationError ? err.code : 'AUTH_INVALID_TOKEN';
      const status = err instanceof AuthVerificationError ? err.status : 401;
      audit.record({
        requestId: getRequestId(req),
        category: 'AUTH',
        action: `auth.${code.toLowerCase()}`,
        outcome: 'DENIED',
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: status,
        detail: code,
      });
      if (err instanceof AuthVerificationError) {
        res.status(err.status).json({ error: err.message, code: err.code });
        return;
      }
      res.status(401).json({ error: 'Invalid authentication token.', code: 'AUTH_INVALID_TOKEN' });
      return;
    }

    const rzpConfigured = isRazorpayConfigured();
    const rzpMode = getRazorpayKeyMode();
    const whConfigured = isWebhookConfigured();

    if (!authUser) {
      const freePlan = SERVER_PLANS.FREE;
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        plans: [SERVER_PLANS.FREE, SERVER_PLANS.PRO],
        authenticated: false,
        currentTier: 'FREE',
        billingMode: 'free',
        subscriptionStatus: 'FREE',
        demoUsed: false,
        demoEligible: false,
        razorpayConfigured: rzpConfigured,
        razorpayMode: rzpMode,
        webhookConfigured: whConfigured,
        subscription: null,
        history: [],
        activePlan: freePlan,
        usage: { used: 0, limit: freePlan.dailyRequestsLimit },
        mediaUsage: {
          ttsUsed: 0,
          ttsLimit: freePlan.audioTtsDailyLimit,
          transcribeUsed: 0,
          transcribeLimit: freePlan.audioTranscribeDailyLimit,
          visionUsed: 0,
          visionLimit: freePlan.visionDailyLimit,
          visualUsed: 0,
          visualLimit: freePlan.visualDailyLimit,
          imageGenUsed: 0,
          imageGenLimit: freePlan.imageGenDailyLimit,
        },
      });
      return;
    }

    await syncDemoFlagFromFirestoreIfNeeded(authUser.uid, req);
    const snapshot = deps.authority.getSnapshot(authUser.uid);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      plans: [SERVER_PLANS.FREE, SERVER_PLANS.PRO],
      authenticated: true,
      currentTier: snapshot.currentTier,
      billingMode: snapshot.billingMode,
      subscriptionStatus: snapshot.subscriptionStatus,
      demoUsed: snapshot.demoUsed,
      demoEligible: snapshot.demoEligible,
      demoActivatedAt: snapshot.demoActivatedAt,
      demoExpiresAt: snapshot.demoExpiresAt,
      razorpayConfigured: rzpConfigured,
      razorpayMode: rzpMode,
      webhookConfigured: whConfigured,
      subscription: snapshot.subscription,
      history: snapshot.history,
      activePlan: snapshot.activePlan,
      usage:
        deps.getDailyUsage?.(authUser.uid) ?? {
          used: 0,
          limit: snapshot.activePlan.dailyRequestsLimit,
        },
      mediaUsage: snapshot.mediaUsage,
    });
  });

  // GET /api/v1/plans/history — Authenticated subscription audit history
  router.get(
    '/history',
    requireAuthMiddleware,
    historyRateLimiter,
    rejectSpoofed,
    async (req: Request, res: Response) => {
      const authUser = await requireAuth(req, res);
      if (!authUser) return;
      const snapshot = deps.authority.getSnapshot(authUser.uid);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        currentTier: snapshot.currentTier,
        billingMode: snapshot.billingMode,
        subscriptionStatus: snapshot.subscriptionStatus,
        demoUsed: snapshot.demoUsed,
        demoEligible: snapshot.demoEligible,
        subscription: snapshot.subscription,
        history: snapshot.history,
      });
    }
  );

  // POST /api/v1/plans/demo/activate — One-time 30-day free Demo Pro activation (no Razorpay checkout)
  router.post(
    '/demo/activate',
    requireAuthMiddleware,
    mutationRateLimiter,
    rejectSpoofed,
    handleDemoActivation
  );

  // POST /api/v1/plans/upgrade — Creates Razorpay order (mode: 'razorpay') or runs Demo (mode: 'demo')
  router.post(
    '/upgrade',
    requireAuthMiddleware,
    mutationRateLimiter,
    rejectSpoofed,
    async (req: Request, res: Response) => {
      const body = (req.body ?? {}) as { mode?: unknown };
      if (body.mode === 'demo') {
        await handleDemoActivation(req, res);
        return;
      }

      const authUser = await requireAuth(req, res);
      if (!authUser) return;

    try {
      if (!isRazorpayConfigured()) {
        res.status(503).json({
          error:
            'Razorpay credentials are not configured yet. Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Settings > Secrets, or activate the free 30-day Demo Mode instead.',
          code: 'RAZORPAY_NOT_CONFIGURED',
        });
        return;
      }

      const keyMode = getRazorpayKeyMode();
      if (keyMode === 'invalid-prefix') {
        res.status(400).json({
          error:
            'RAZORPAY_KEY_ID has an invalid format. It must start with "rzp_test_" (test mode) or "rzp_live_" (live mode). Copy the Key ID from Razorpay Dashboard > Account & Settings > API Keys into Settings > Secrets.',
          code: 'RAZORPAY_INVALID_KEY_ID',
        });
        return;
      }

      const keyId = readEnvSecret('RAZORPAY_KEY_ID');
      const keySecret = readEnvSecret('RAZORPAY_KEY_SECRET');
      const receipt = `nexora_pro_${authUser.uid.slice(0, 12)}_${Date.now()}`;
      const authHeader = Buffer.from(`${keyId}:${keySecret}`).toString('base64');

      const orderRes = await fetchImpl('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${authHeader}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: SERVER_PLANS.PRO.amountPaise,
          currency: SERVER_PLANS.PRO.currency,
          receipt: receipt.slice(0, 40),
          notes: {
            plan: 'PRO',
            priceInr: String(SERVER_PLANS.PRO.priceInr),
            userId: authUser.uid,
          },
        }),
      });

      if (!orderRes.ok) {
        const errBody = await orderRes.text().catch(() => '');
        const message = formatRazorpayOrderError(orderRes.status, errBody);
        audit.record({
          requestId: getRequestId(req),
          category: 'BILLING',
          action: 'billing.razorpay_order_failed',
          outcome: 'ERROR',
          uid: authUser.uid,
          method: req.method,
          path: req.originalUrl || req.path,
          statusCode: 502,
          detail: `http_${orderRes.status}`,
        });
        res.status(502).json({ error: message, code: 'RAZORPAY_ORDER_FAILED', status: orderRes.status });
        return;
      }

      const order = (await orderRes.json()) as { id: string; amount: number; currency: string };
      if (!order?.id || typeof order.id !== 'string') {
        res.status(502).json({ error: 'Razorpay returned an invalid order response.', code: 'RAZORPAY_ORDER_FAILED' });
        return;
      }

      try {
        deps.orders.registerOrder({
          orderId: order.id,
          ownerUid: authUser.uid,
          amountPaise: order.amount,
          currency: order.currency,
          receipt: receipt.slice(0, 40),
        });
      } catch {
        res.status(502).json({
          error: 'Razorpay order amount or currency did not match the ₹20 INR Pro plan.',
          code: 'INVALID_ORDER_AMOUNT',
        });
        return;
      }

      audit.record({
        requestId: getRequestId(req),
        category: 'BILLING',
        action: 'billing.razorpay_order_created',
        outcome: 'SUCCESS',
        uid: authUser.uid,
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 200,
        detail: `order=${order.id}`,
      });

      res.json({
        checkoutRequired: true,
        keyId,
        razorpayMode: keyMode,
        orderId: order.id,
        amountPaise: order.amount,
        currency: order.currency,
        priceInr: SERVER_PLANS.PRO.priceInr,
        message: 'Complete the ₹20 INR payment to unlock Pro.',
      });
    } catch (err) {
      audit.record({
        requestId: getRequestId(req),
        category: 'BILLING',
        action: 'billing.razorpay_order_failed',
        outcome: 'ERROR',
        uid: authUser.uid,
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 500,
        detail: err instanceof Error ? err.message : 'unknown',
      });
      res.status(500).json({ error: 'Unable to reach Razorpay servers right now. Check network connectivity and retry.' });
    }
  });

  // POST /api/v1/plans/verify-payment — Backend-only HMAC signature & ownership verification
  router.post(
    '/verify-payment',
    requireAuthMiddleware,
    mutationRateLimiter,
    rejectSpoofed,
    async (req: Request, res: Response) => {
      const authUser = await requireAuth(req, res);
      if (!authUser) return;

    if (!isRazorpayConfigured()) {
      res.status(503).json({
        error: 'Razorpay credentials are not configured on the server.',
        code: 'RAZORPAY_NOT_CONFIGURED',
      });
      return;
    }

    const body = (req.body ?? {}) as {
      razorpay_order_id?: unknown;
      razorpay_payment_id?: unknown;
      razorpay_signature?: unknown;
    };
    const orderId = typeof body.razorpay_order_id === 'string' ? body.razorpay_order_id.trim() : '';
    const paymentId = typeof body.razorpay_payment_id === 'string' ? body.razorpay_payment_id.trim() : '';
    const signature = typeof body.razorpay_signature === 'string' ? body.razorpay_signature.trim() : '';

    if (!orderId || !paymentId || !signature) {
      res.status(400).json({
        error: 'Missing payment verification fields.',
        code: 'PAYMENT_VERIFICATION_FAILED',
      });
      return;
    }

    const order = deps.orders.getOrder(orderId);
    if (!order || order.amountPaise !== SERVER_PLANS.PRO.amountPaise || order.currency !== 'INR') {
      res.status(400).json({
        error: 'Order was not issued by this server or has expired.',
        code: 'ORDER_NOT_FOUND',
      });
      return;
    }

    if (!order.ownerUid || order.ownerUid !== authUser.uid) {
      audit.record({
        requestId: getRequestId(req),
        category: 'BILLING',
        action: 'billing.cross_user_denied',
        outcome: 'DENIED',
        uid: authUser.uid,
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 403,
        detail: `order=${orderId}`,
      });
      res.status(403).json({
        error: 'This payment order does not belong to your account.',
        code: 'ORDER_OWNER_MISMATCH',
      });
      return;
    }

    const valid = verifyRazorpayPaymentSignature({
      orderId,
      paymentId,
      signature,
      keySecret: readEnvSecret('RAZORPAY_KEY_SECRET'),
    });
    if (!valid) {
      audit.record({
        requestId: getRequestId(req),
        category: 'BILLING',
        action: 'billing.payment_failed',
        outcome: 'DENIED',
        uid: authUser.uid,
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 400,
        detail: 'invalid_signature',
      });
      res.status(400).json({
        error: 'Payment signature verification failed. Pro was not activated.',
        code: 'PAYMENT_VERIFICATION_FAILED',
      });
      return;
    }

    let markResult: { alreadyProcessed: boolean };
    try {
      markResult = deps.orders.markOrderPaid(orderId, paymentId, authUser.uid);
    } catch (err) {
      const code = err instanceof Error ? err.message : 'ORDER_ERROR';
      if (code === 'ORDER_OWNER_MISMATCH') {
        audit.record({
          requestId: getRequestId(req),
          category: 'BILLING',
          action: 'billing.cross_user_denied',
          outcome: 'DENIED',
          uid: authUser.uid,
          method: req.method,
          path: req.originalUrl || req.path,
          statusCode: 403,
        });
        res.status(403).json({
          error: 'This payment order does not belong to your account.',
          code: 'ORDER_OWNER_MISMATCH',
        });
        return;
      }
      if (code === 'PAYMENT_ID_CONFLICT') {
        audit.record({
          requestId: getRequestId(req),
          category: 'BILLING',
          action: 'billing.payment_id_conflict',
          outcome: 'DENIED',
          uid: authUser.uid,
          method: req.method,
          path: req.originalUrl || req.path,
          statusCode: 409,
          detail: `payment=${paymentId}`,
        });
        res.status(409).json({
          error: 'This payment ID has already been applied to a different order.',
          code: 'PAYMENT_ID_CONFLICT',
        });
        return;
      }
      res.status(400).json({ error: 'Unable to finalize order.', code });
      return;
    }

    let firestoreSync;
    if (!markResult.alreadyProcessed) {
      const activated = deps.authority.activateRazorpay({
        uid: authUser.uid,
        orderId,
        paymentId,
        amountPaise: order.amountPaise,
        currency: order.currency,
      });
      firestoreSync = activated.syncPayload;
      deps.onPlanTierChanged?.(
        authUser.uid,
        activated.snapshot.currentTier,
        activated.snapshot.activePlan.dailyRequestsLimit
      );
      audit.record({
        requestId: getRequestId(req),
        category: 'BILLING',
        action: 'billing.payment_verified',
        outcome: 'SUCCESS',
        uid: authUser.uid,
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 200,
        detail: `order=${orderId}`,
      });
    } else {
      audit.record({
        requestId: getRequestId(req),
        category: 'BILLING',
        action: 'billing.payment_duplicate',
        outcome: 'ALLOWED',
        uid: authUser.uid,
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 200,
        detail: `order=${orderId}`,
      });
    }

    const snapshot = deps.authority.getSnapshot(authUser.uid);
    res.json({
      verified: true,
      alreadyProcessed: markResult.alreadyProcessed,
      currentTier: snapshot.currentTier,
      billingMode: snapshot.billingMode,
      subscriptionStatus: snapshot.subscriptionStatus,
      demoUsed: snapshot.demoUsed,
      demoEligible: snapshot.demoEligible,
      subscription: snapshot.subscription,
      activePlan: snapshot.activePlan,
      history: snapshot.history,
      usage:
        deps.getDailyUsage?.(authUser.uid) ?? {
          used: 0,
          limit: snapshot.activePlan.dailyRequestsLimit,
        },
      mediaUsage: snapshot.mediaUsage,
      ...(firestoreSync ? { firestoreSync } : {}),
      message: markResult.alreadyProcessed
        ? 'Payment already verified — Pro plan is active.'
        : 'Payment of ₹20 INR verified! Pro subscription is now active for 30 days.',
    });
  });

  // POST /api/v1/plans/webhook — Raw-body HMAC verification & idempotent lifecycle handling
  router.post('/webhook', publicRateLimiter, (req: Request, res: Response) => {
    const webhookSecret = readEnvSecret('RAZORPAY_WEBHOOK_SECRET');
    if (!webhookSecret) {
      res.status(503).json({
        error: 'RAZORPAY_WEBHOOK_SECRET is not configured.',
        code: 'WEBHOOK_NOT_CONFIGURED',
      });
      return;
    }

    const receivedSig = req.headers['x-razorpay-signature'];
    if (typeof receivedSig !== 'string' || !receivedSig.trim()) {
      audit.record({
        requestId: getRequestId(req),
        category: 'WEBHOOK',
        action: 'webhook.signature_missing',
        outcome: 'DENIED',
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 400,
      });
      res.status(400).json({ error: 'Missing webhook signature.', code: 'WEBHOOK_SIGNATURE_MISSING' });
      return;
    }

    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
    if (rawBody.length === 0) {
      res.status(400).json({ error: 'Empty webhook payload.', code: 'WEBHOOK_EMPTY_BODY' });
      return;
    }

    const valid = verifyRazorpayWebhookSignature(rawBody, receivedSig, webhookSecret);
    if (!valid) {
      audit.record({
        requestId: getRequestId(req),
        category: 'WEBHOOK',
        action: 'webhook.signature_invalid',
        outcome: 'DENIED',
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 400,
      });
      res.status(400).json({ error: 'Invalid webhook signature.', code: 'WEBHOOK_SIGNATURE_INVALID' });
      return;
    }

    let event: {
      event?: string;
      payload?: {
        payment?: {
          entity?: {
            id?: string;
            order_id?: string;
            amount?: number;
            currency?: string;
            status?: string;
            notes?: { userId?: string };
          };
        };
        order?: {
          entity?: {
            id?: string;
            amount?: number;
            currency?: string;
            notes?: { userId?: string };
          };
        };
        refund?: {
          entity?: {
            id?: string;
            payment_id?: string;
            amount?: number;
          };
        };
        subscription?: {
          entity?: {
            id?: string;
            status?: string;
            notes?: { userId?: string };
          };
        };
      };
    };

    try {
      event = JSON.parse(rawBody.toString('utf8'));
    } catch {
      res.status(400).json({ error: 'Malformed webhook JSON payload.', code: 'WEBHOOK_INVALID_JSON' });
      return;
    }

    const eventName = typeof event.event === 'string' ? event.event : '';
    const payment = event.payload?.payment?.entity;
    const orderEntity = event.payload?.order?.entity;
    const refund = event.payload?.refund?.entity;
    const subscriptionEntity = event.payload?.subscription?.entity;

    const entityId =
      payment?.id || refund?.id || orderEntity?.id || subscriptionEntity?.id || '';
    const eventKey = buildWebhookEventKey(
      req.headers['x-razorpay-event-id'],
      eventName,
      entityId,
      rawBody
    );

    if (deps.orders.markWebhookEventProcessed(eventKey)) {
      audit.record({
        requestId: getRequestId(req),
        category: 'WEBHOOK',
        action: 'webhook.duplicate',
        outcome: 'ALLOWED',
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 200,
        detail: eventName,
      });
      res.json({ received: true, duplicate: true, event: eventName });
      return;
    }

    // Activation / Renewal events
    if (eventName === 'payment.captured' || eventName === 'order.paid' || eventName === 'subscription.charged') {
      const paymentId = payment?.id;
      const orderId = payment?.order_id || orderEntity?.id;
      const amount = payment?.amount ?? orderEntity?.amount;
      const currency = payment?.currency ?? orderEntity?.currency;

      if (
        !paymentId ||
        !orderId ||
        amount !== SERVER_PLANS.PRO.amountPaise ||
        currency !== 'INR'
      ) {
        res.json({ received: true, ignored: true, reason: 'invalid_amount_or_ids' });
        return;
      }

      const trackedOrder = deps.orders.getOrder(orderId);
      const ownerUid =
        trackedOrder?.ownerUid ||
        (typeof payment?.notes?.userId === 'string' && payment.notes.userId.trim()) ||
        (typeof orderEntity?.notes?.userId === 'string' && orderEntity.notes.userId.trim()) ||
        '';

      // Never activate Pro if no authenticated owner UID can be resolved
      if (!ownerUid) {
        audit.record({
          requestId: getRequestId(req),
          category: 'WEBHOOK',
          action: 'webhook.missing_owner_ignored',
          outcome: 'DENIED',
          method: req.method,
          path: req.originalUrl || req.path,
          statusCode: 200,
          detail: eventName,
        });
        res.json({ received: true, ignored: true, reason: 'missing_owner_uid' });
        return;
      }

      if (deps.orders.isPaymentProcessed(paymentId)) {
        audit.record({
          requestId: getRequestId(req),
          category: 'WEBHOOK',
          action: 'webhook.duplicate',
          outcome: 'ALLOWED',
          uid: ownerUid,
          method: req.method,
          path: req.originalUrl || req.path,
          statusCode: 200,
          detail: eventName,
        });
        res.json({ received: true, duplicate: true, event: eventName });
        return;
      }

      if (trackedOrder) {
        try {
          const marked = deps.orders.markOrderPaid(orderId, paymentId, ownerUid);
          if (marked.alreadyProcessed) {
            res.json({ received: true, duplicate: true, event: eventName });
            return;
          }
        } catch {
          res.json({ received: true, ignored: true, reason: 'order_conflict' });
          return;
        }
      } else {
        // Track order created prior to restart so subsequent duplicate webhooks are caught
        deps.orders.registerOrder({
          orderId,
          ownerUid,
          amountPaise: amount,
          currency,
          receipt: `wh_${orderId.slice(0, 24)}`,
        });
        deps.orders.markOrderPaid(orderId, paymentId, ownerUid);
      }

      const activated = deps.authority.activateRazorpay({
        uid: ownerUid,
        orderId,
        paymentId,
        amountPaise: amount,
        currency,
      });
      deps.onPlanTierChanged?.(
        ownerUid,
        activated.snapshot.currentTier,
        activated.snapshot.activePlan.dailyRequestsLimit
      );
      audit.record({
        requestId: getRequestId(req),
        category: 'WEBHOOK',
        action: 'webhook.activated',
        outcome: 'SUCCESS',
        uid: ownerUid,
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 200,
        detail: `${eventName} order=${orderId}`,
      });
      res.json({ received: true, activated: true, event: eventName });
      return;
    }

    // Cancellation / Halt / Refund events
    if (
      eventName === 'subscription.cancelled' ||
      eventName === 'subscription.halted' ||
      eventName === 'payment.refunded' ||
      eventName === 'refund.processed'
    ) {
      const targetPaymentId = refund?.payment_id || payment?.id;
      const targetOrder = targetPaymentId
        ? deps.orders.findOrderByPaymentId(targetPaymentId)
        : payment?.order_id
        ? deps.orders.getOrder(payment.order_id)
        : undefined;
      const ownerUid =
        targetOrder?.ownerUid ||
        (typeof subscriptionEntity?.notes?.userId === 'string' && subscriptionEntity.notes.userId.trim()) ||
        (typeof payment?.notes?.userId === 'string' && payment.notes.userId.trim()) ||
        '';

      if (ownerUid) {
        if (targetOrder) {
          deps.orders.markOrderStatus(
            targetOrder.orderId,
            eventName.includes('refund') ? 'refunded' : 'cancelled'
          );
        }
        const cancelled = deps.authority.cancelSubscription(
          ownerUid,
          `Subscription ended via Razorpay event (${eventName}).`
        );
        deps.onPlanTierChanged?.(
          ownerUid,
          cancelled.snapshot.currentTier,
          cancelled.snapshot.activePlan.dailyRequestsLimit
        );
        audit.record({
          requestId: getRequestId(req),
          category: 'WEBHOOK',
          action: 'webhook.cancelled',
          outcome: 'SUCCESS',
          uid: ownerUid,
          method: req.method,
          path: req.originalUrl || req.path,
          statusCode: 200,
          detail: eventName,
        });
        res.json({ received: true, cancelled: true, event: eventName });
        return;
      }
      audit.record({
        requestId: getRequestId(req),
        category: 'WEBHOOK',
        action: 'webhook.missing_owner_ignored',
        outcome: 'DENIED',
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 200,
        detail: eventName,
      });
      res.json({ received: true, ignored: true, reason: 'missing_owner_uid' });
      return;
    }

    // Expiration events
    if (eventName === 'subscription.expired' || eventName === 'subscription.completed') {
      const ownerUid =
        (typeof subscriptionEntity?.notes?.userId === 'string' && subscriptionEntity.notes.userId.trim()) ||
        '';
      if (ownerUid) {
        const expired = deps.authority.expireSubscription(
          ownerUid,
          `Subscription expired via Razorpay event (${eventName}).`
        );
        deps.onPlanTierChanged?.(
          ownerUid,
          expired.snapshot.currentTier,
          expired.snapshot.activePlan.dailyRequestsLimit
        );
        audit.record({
          requestId: getRequestId(req),
          category: 'WEBHOOK',
          action: 'webhook.expired',
          outcome: 'SUCCESS',
          uid: ownerUid,
          method: req.method,
          path: req.originalUrl || req.path,
          statusCode: 200,
          detail: eventName,
        });
        res.json({ received: true, expired: true, event: eventName });
        return;
      }
      audit.record({
        requestId: getRequestId(req),
        category: 'WEBHOOK',
        action: 'webhook.missing_owner_ignored',
        outcome: 'DENIED',
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 200,
        detail: eventName,
      });
      res.json({ received: true, ignored: true, reason: 'missing_owner_uid' });
      return;
    }

    res.json({ received: true, ignored: true, event: eventName });
  });

  // POST /api/v1/plans/cancel & POST /api/v1/plans/downgrade — Authenticated cancellation
  const handleCancel = async (req: Request, res: Response) => {
    const authUser = await requireAuth(req, res);
    if (!authUser) return;

    const cancelled = deps.authority.cancelSubscription(
      authUser.uid,
      'Cancelled by user from plan settings.'
    );
    deps.onPlanTierChanged?.(
      authUser.uid,
      cancelled.snapshot.currentTier,
      cancelled.snapshot.activePlan.dailyRequestsLimit
    );
    audit.record({
      requestId: getRequestId(req),
      category: 'BILLING',
      action: 'billing.cancelled',
      outcome: 'SUCCESS',
      uid: authUser.uid,
      method: req.method,
      path: req.originalUrl || req.path,
      statusCode: 200,
    });
    res.json({
      cancelled: true,
      downgraded: true,
      currentTier: cancelled.snapshot.currentTier,
      billingMode: cancelled.snapshot.billingMode,
      subscriptionStatus: cancelled.snapshot.subscriptionStatus,
      demoUsed: cancelled.snapshot.demoUsed,
      demoEligible: cancelled.snapshot.demoEligible,
      subscription: cancelled.snapshot.subscription,
      activePlan: cancelled.snapshot.activePlan,
      history: cancelled.snapshot.history,
      usage:
        deps.getDailyUsage?.(authUser.uid) ?? {
          used: 0,
          limit: cancelled.snapshot.activePlan.dailyRequestsLimit,
        },
      mediaUsage: cancelled.snapshot.mediaUsage,
      firestoreSync: cancelled.syncPayload,
      message: 'Subscription cancelled. Your account is now on the Free plan (₹0/month).',
    });
  };

  router.post('/cancel', requireAuthMiddleware, mutationRateLimiter, rejectSpoofed, handleCancel);
  router.post('/downgrade', requireAuthMiddleware, mutationRateLimiter, rejectSpoofed, handleCancel);

  return router;
}
