import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { ModelRouter } from './server/ai/modelRouter';
import { runBoundedDebate, runJudgeEvaluation } from './server/ai/judgeEngine';
import { analyzeDocument } from './server/ai/documentService';
import { PlanQuotaManager, SERVER_PLANS } from './server/ai/plans';
import {
  analyzeImage,
  generateSpeechTts,
  transcribeAudio,
} from './server/ai/mediaService';
import {
  generateVisualExplanation,
  type VisualDiagramType,
} from './server/ai/visualService';
import {
  RazorpayOrderStore,
  formatRazorpayOrderError,
  getRazorpayKeyMode,
  readEnvSecret,
  verifyRazorpayPaymentSignature,
  verifyRazorpayWebhookSignature,
} from './server/ai/razorpayBilling';
import {
  generateFreeImage,
  searchReferenceImages,
  type ImageAspectRatio,
  type ImageStylePreset,
} from './server/ai/imageGenService';
import {
  SlidingWindowRateLimiter,
  createRateLimitMiddleware,
} from './server/middleware/rateLimiter';
import type { ProviderResponse, TaskCategory } from './server/ai/types';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const VALID_TASKS: TaskCategory[] = [
  'general',
  'coding',
  'education',
  'writing',
  'summarization',
  'reasoning',
];

const app = express();
const router = new ModelRouter();
const planManager = new PlanQuotaManager();
const razorpayOrders = new RazorpayOrderStore();
router.setDailyLimit(planManager.getActivePlan().dailyRequestsLimit);
const aiRateLimiter = createRateLimitMiddleware(new SlidingWindowRateLimiter(20, 60_000));
const PORT = Number(process.env.PORT || 3000);

const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ?? '')
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);

interface PreviewProfile {
  id: string;
  fullName: string;
  email: string;
  defaultTaskCategory: TaskCategory;
  theme: 'light' | 'dark' | 'system';
  plan: string;
  updatedAt: string;
}

const DEFAULT_PREVIEW_PROFILE: PreviewProfile = {
  id: 'preview-user',
  fullName: 'Workspace User',
  email: 'user@nexora.ai',
  defaultTaskCategory: 'general',
  theme: 'light',
  plan: 'FREE',
  updatedAt: new Date().toISOString(),
};

let previewProfile: PreviewProfile = { ...DEFAULT_PREVIEW_PROFILE };

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');

  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.length > 0 && ALLOWED_ORIGINS.includes(origin.replace(/\/+$/, ''))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
  }
  next();
});
app.use('/api/v1/plans/webhook', express.raw({ type: 'application/json', limit: '256kb' }));
app.use('/api/v1/documents/analyze', express.json({ limit: '14mb' }));
app.use('/api/v1/media/transcribe', express.json({ limit: '14mb' }));
app.use('/api/v1/media/image-analyze', express.json({ limit: '14mb' }));
app.use(express.json({ limit: '256kb' }));

app.get('/api/v1/health', async (_req: Request, res: Response) => {
  const providers = await router.getProviderHealthList(false);
  const healthyProviders = providers.filter((p) => p.status === 'HEALTHY').length;
  res.json({
    status: 'UP',
    uptimeSeconds: Math.floor(process.uptime()),
    healthyProviders,
    totalProviders: providers.length,
    usage: router.getDailyUsage(),
  });
});

app.get('/api/v1/providers', async (req: Request, res: Response) => {
  try {
    const forceRefresh = req.query.refresh === 'true';
    const providers = await router.getProviderHealthList(forceRefresh);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ providers, usage: router.getDailyUsage() });
  } catch {
    res.status(500).json({ error: 'Unable to check provider availability.' });
  }
});

app.get('/api/v1/usage/summary', (_req: Request, res: Response) => {
  res.json({
    ...router.getUsageSummary(),
    planTier: planManager.getTier(),
    mediaUsage: planManager.getMediaUsage(),
  });
});

app.get('/api/v1/plans', (_req: Request, res: Response) => {
  const activePlan = planManager.getActivePlan();
  res.json({
    plans: [SERVER_PLANS.FREE, SERVER_PLANS.PRO],
    currentTier: activePlan.tier,
    billingMode: planManager.getBillingMode(),
    razorpayConfigured: planManager.isRazorpayConfigured(),
    razorpayMode: getRazorpayKeyMode(),
    webhookConfigured: planManager.isWebhookConfigured(),
    subscription: planManager.getSubscription(),
    activePlan,
    usage: router.getDailyUsage(),
    mediaUsage: planManager.getMediaUsage(),
  });
});

app.post('/api/v1/plans/upgrade', async (_req: Request, res: Response) => {
  try {
    if (planManager.isRazorpayConfigured()) {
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
      const receipt = `nexora_pro_${Date.now()}`;
      const authHeader = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
      const orderRes = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${authHeader}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: SERVER_PLANS.PRO.amountPaise,
          currency: SERVER_PLANS.PRO.currency,
          receipt,
          notes: { plan: 'PRO', priceInr: '20' },
        }),
      });
      if (!orderRes.ok) {
        const errBody = await orderRes.text().catch(() => '');
        const message = formatRazorpayOrderError(orderRes.status, errBody);
        console.error(`[Razorpay order error] HTTP ${orderRes.status} (mode=${keyMode}): ${message}`);
        res.status(502).json({ error: message, code: 'RAZORPAY_ORDER_FAILED', status: orderRes.status });
        return;
      }
      const order = (await orderRes.json()) as { id: string; amount: number; currency: string };
      razorpayOrders.registerOrder({
        orderId: order.id,
        amountPaise: order.amount,
        currency: order.currency,
        receipt,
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
      return;
    }

    planManager.activatePro('preview-pro');
    router.setDailyLimit(planManager.getActivePlan().dailyRequestsLimit);
    previewProfile = { ...previewProfile, plan: 'PRO', updatedAt: new Date().toISOString() };
    res.json({
      upgraded: true,
      previewActivation: true,
      currentTier: 'PRO',
      billingMode: 'preview-pro',
      activePlan: planManager.getActivePlan(),
      usage: router.getDailyUsage(),
      mediaUsage: planManager.getMediaUsage(),
      message: 'Pro preview mode activated (₹20/month INR plan — no real payment charged in preview).',
    });
  } catch (err) {
    console.error('[Razorpay upgrade exception]', err instanceof Error ? err.message : 'unknown');
    res.status(500).json({ error: 'Unable to reach Razorpay servers right now. Check network connectivity and retry.' });
  }
});

app.post('/api/v1/plans/verify-payment', (req: Request, res: Response) => {
  if (!planManager.isRazorpayConfigured()) {
    res.status(503).json({ error: 'Razorpay credentials are not configured on the server.' });
    return;
  }
  const body = req.body as {
    razorpay_order_id?: unknown;
    razorpay_payment_id?: unknown;
    razorpay_signature?: unknown;
  };
  const orderId = typeof body.razorpay_order_id === 'string' ? body.razorpay_order_id.trim() : '';
  const paymentId = typeof body.razorpay_payment_id === 'string' ? body.razorpay_payment_id.trim() : '';
  const signature = typeof body.razorpay_signature === 'string' ? body.razorpay_signature.trim() : '';

  if (!orderId || !paymentId || !signature) {
    res.status(400).json({ error: 'Missing payment verification fields.' });
    return;
  }

  const order = razorpayOrders.getOrder(orderId);
  if (!order || order.amountPaise !== SERVER_PLANS.PRO.amountPaise || order.currency !== 'INR') {
    res.status(400).json({ error: 'Order was not issued by this server or has expired.' });
    return;
  }

  const valid = verifyRazorpayPaymentSignature({
    orderId,
    paymentId,
    signature,
    keySecret: readEnvSecret('RAZORPAY_KEY_SECRET'),
  });
  if (!valid) {
    res.status(400).json({ error: 'Payment signature verification failed. Pro was not activated.' });
    return;
  }

  const { alreadyProcessed } = razorpayOrders.markOrderPaid(orderId, paymentId);
  if (!alreadyProcessed) {
    planManager.activatePro('razorpay-active', { paymentId, orderId });
    router.setDailyLimit(planManager.getActivePlan().dailyRequestsLimit);
    previewProfile = { ...previewProfile, plan: 'PRO', updatedAt: new Date().toISOString() };
  }

  res.json({
    verified: true,
    alreadyProcessed,
    currentTier: planManager.getTier(),
    billingMode: planManager.getBillingMode(),
    subscription: planManager.getSubscription(),
    activePlan: planManager.getActivePlan(),
    usage: router.getDailyUsage(),
    mediaUsage: planManager.getMediaUsage(),
    message: alreadyProcessed
      ? 'Payment already verified — Pro plan is active.'
      : 'Payment of ₹20 INR verified! Pro subscription is now active for 30 days.',
  });
});

app.post('/api/v1/plans/webhook', (req: Request, res: Response) => {
  const webhookSecret = readEnvSecret('RAZORPAY_WEBHOOK_SECRET');
  if (!webhookSecret) {
    res.status(503).json({ error: 'RAZORPAY_WEBHOOK_SECRET is not configured.' });
    return;
  }
  const receivedSig = req.headers['x-razorpay-signature'];
  if (typeof receivedSig !== 'string' || !receivedSig.trim()) {
    res.status(400).json({ error: 'Missing webhook signature.' });
    return;
  }
  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
  if (rawBody.length === 0) {
    res.status(400).json({ error: 'Empty webhook payload.' });
    return;
  }
  const valid = verifyRazorpayWebhookSignature(rawBody, receivedSig, webhookSecret);
  if (!valid) {
    res.status(400).json({ error: 'Invalid webhook signature.' });
    return;
  }

  try {
    const event = JSON.parse(rawBody.toString('utf8')) as {
      event?: string;
      payload?: {
        payment?: {
          entity?: {
            id?: string;
            order_id?: string;
            amount?: number;
            currency?: string;
            status?: string;
          };
        };
      };
    };
    const eventName = event.event || '';
    const payment = event.payload?.payment?.entity;
    if (
      (eventName === 'payment.captured' || eventName === 'order.paid') &&
      payment?.id &&
      payment.order_id &&
      payment.amount === SERVER_PLANS.PRO.amountPaise &&
      payment.currency === 'INR'
    ) {
      if (!razorpayOrders.isPaymentProcessed(payment.id)) {
        if (razorpayOrders.getOrder(payment.order_id)) {
          razorpayOrders.markOrderPaid(payment.order_id, payment.id);
        }
        planManager.activatePro('razorpay-active', {
          paymentId: payment.id,
          orderId: payment.order_id,
        });
        router.setDailyLimit(planManager.getActivePlan().dailyRequestsLimit);
        previewProfile = { ...previewProfile, plan: 'PRO', updatedAt: new Date().toISOString() };
      }
    }
    res.json({ received: true });
  } catch {
    res.status(400).json({ error: 'Malformed webhook JSON payload.' });
  }
});

app.post('/api/v1/plans/downgrade', (_req: Request, res: Response) => {
  planManager.downgradeToFree();
  router.setDailyLimit(planManager.getActivePlan().dailyRequestsLimit);
  previewProfile = { ...previewProfile, plan: 'FREE', updatedAt: new Date().toISOString() };
  res.json({
    downgraded: true,
    currentTier: 'FREE',
    billingMode: 'free',
    activePlan: planManager.getActivePlan(),
    usage: router.getDailyUsage(),
    mediaUsage: planManager.getMediaUsage(),
    message: 'Switched back to Free plan (₹0/month).',
  });
});

app.post('/api/v1/arena/ask', aiRateLimiter, async (req: Request, res: Response) => {
  try {
    const body = req.body as {
      prompt?: unknown;
      taskCategory?: unknown;
      modelIds?: unknown;
      autoRoute?: unknown;
      idempotencyKey?: unknown;
    };

    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    if (!prompt || prompt.length > 8000) {
      res.status(400).json({ error: 'Prompt must be between 1 and 8,000 characters.' });
      return;
    }

    const rawTask = typeof body.taskCategory === 'string' ? body.taskCategory : 'general';
    const taskCategory: TaskCategory = VALID_TASKS.includes(rawTask as TaskCategory)
      ? (rawTask as TaskCategory)
      : 'general';

    const activePlan = planManager.getActivePlan();
    const modelIds = Array.isArray(body.modelIds)
      ? body.modelIds.filter((id): id is string => typeof id === 'string')
      : undefined;

    if (modelIds && modelIds.length > activePlan.maxArenaModels) {
      res.status(403).json({
        error: `${activePlan.name} plan allows up to ${activePlan.maxArenaModels} models per query. Upgrade to Pro (₹20/month) to compare up to 4 models.`,
        code: 'PRO_PLAN_REQUIRED',
      });
      return;
    }

    const autoRoute = Boolean(body.autoRoute);
    const idempotencyKey =
      typeof body.idempotencyKey === 'string' && body.idempotencyKey.length <= 80
        ? body.idempotencyKey
        : undefined;

    const result = await router.askArena({
      prompt,
      taskCategory,
      modelIds,
      autoRoute,
      idempotencyKey,
    });

    res.json(result);
  } catch (err) {
    const code = err instanceof Error ? err.message : 'UNKNOWN';
    if (code === 'DAILY_QUOTA_EXCEEDED') {
      res.status(429).json({ error: 'Daily request quota reached. Try again tomorrow.' });
      return;
    }
    if (code === 'NO_VALID_MODELS_SELECTED') {
      res.status(400).json({ error: 'Select at least one supported AI model.' });
      return;
    }
    res.status(500).json({ error: 'Unable to process Arena request.' });
  }
});

app.post('/api/v1/arena/stream', aiRateLimiter, async (req: Request, res: Response) => {
  const body = req.body as {
    prompt?: unknown;
    taskCategory?: unknown;
    modelIds?: unknown;
    autoRoute?: unknown;
    idempotencyKey?: unknown;
  };

  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  if (!prompt || prompt.length > 8000) {
    res.status(400).json({ error: 'Prompt must be between 1 and 8,000 characters.' });
    return;
  }

  const rawTask = typeof body.taskCategory === 'string' ? body.taskCategory : 'general';
  const taskCategory: TaskCategory = VALID_TASKS.includes(rawTask as TaskCategory)
    ? (rawTask as TaskCategory)
    : 'general';

  const activePlan = planManager.getActivePlan();
  const modelIds = Array.isArray(body.modelIds)
    ? body.modelIds.filter((id): id is string => typeof id === 'string')
    : undefined;

  if (modelIds && modelIds.length > activePlan.maxArenaModels) {
    res.status(403).json({
      error: `${activePlan.name} plan allows up to ${activePlan.maxArenaModels} models per query. Upgrade to Pro (₹20/month) to compare up to 4 models.`,
      code: 'PRO_PLAN_REQUIRED',
    });
    return;
  }

  const autoRoute = Boolean(body.autoRoute);
  const idempotencyKey =
    typeof body.idempotencyKey === 'string' && body.idempotencyKey.length <= 80
      ? body.idempotencyKey
      : undefined;

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const abortController = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  });

  const writeEvent = (event: unknown) => {
    if (res.writableEnded || res.destroyed) return;
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };

  try {
    await router.streamArena(
      { prompt, taskCategory, modelIds, autoRoute, idempotencyKey },
      (event) => writeEvent(event),
      abortController.signal
    );
  } catch (err) {
    const code = err instanceof Error ? err.message : 'UNKNOWN';
    if (code === 'DAILY_QUOTA_EXCEEDED') {
      writeEvent({ type: 'error', status: 429, error: 'Daily request quota reached. Try again tomorrow.' });
    } else if (code === 'NO_VALID_MODELS_SELECTED') {
      writeEvent({ type: 'error', status: 400, error: 'Select at least one supported AI model.' });
    } else {
      writeEvent({ type: 'error', status: 500, error: 'Unable to stream Arena responses.' });
    }
  } finally {
    if (!res.writableEnded) {
      res.end();
    }
  }
});

app.get('/api/v1/profile', (_req: Request, res: Response) => {
  res.json({
    ...previewProfile,
    planTier: planManager.getTier(),
    billingMode: planManager.getBillingMode(),
    usage: router.getDailyUsage(),
    mediaUsage: planManager.getMediaUsage(),
    persistenceMode: 'preview-memory',
  });
});

app.put('/api/v1/profile', (req: Request, res: Response) => {
  const body = req.body as {
    fullName?: unknown;
    defaultTaskCategory?: unknown;
    theme?: unknown;
  };
  const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : previewProfile.fullName;
  if (!fullName || fullName.length > 120) {
    res.status(400).json({ error: 'Display name must be between 1 and 120 characters.' });
    return;
  }
  const rawTask =
    typeof body.defaultTaskCategory === 'string'
      ? body.defaultTaskCategory
      : previewProfile.defaultTaskCategory;
  const defaultTaskCategory: TaskCategory = VALID_TASKS.includes(rawTask as TaskCategory)
    ? (rawTask as TaskCategory)
    : previewProfile.defaultTaskCategory;
  const rawTheme = typeof body.theme === 'string' ? body.theme : previewProfile.theme;
  const theme: PreviewProfile['theme'] =
    rawTheme === 'light' || rawTheme === 'dark' || rawTheme === 'system'
      ? rawTheme
      : previewProfile.theme;

  previewProfile = {
    ...previewProfile,
    fullName,
    defaultTaskCategory,
    theme,
    updatedAt: new Date().toISOString(),
  };

  res.json({
    ...previewProfile,
    usage: router.getDailyUsage(),
    persistenceMode: 'preview-memory',
  });
});

app.put('/api/v1/profile/password', (req: Request, res: Response) => {
  const body = req.body as { currentPassword?: unknown; newPassword?: unknown };
  const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
  const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
  if (!currentPassword) {
    res.status(400).json({ error: 'Enter your current password.' });
    return;
  }
  if (newPassword.length < 8) {
    res.status(400).json({ error: 'New password must be at least 8 characters.' });
    return;
  }
  res.json({
    updated: true,
    persistenceMode: 'preview-memory',
    message:
      'Password validated. In production deployment, Spring Boot + MySQL 8 securely hashes and persists password updates via BCrypt.',
  });
});

app.delete('/api/v1/profile', (req: Request, res: Response) => {
  const body = req.body as { confirmed?: unknown };
  if (body?.confirmed !== true) {
    res.status(400).json({ error: 'Account deletion must be explicitly confirmed.' });
    return;
  }
  previewProfile = { ...DEFAULT_PREVIEW_PROFILE, updatedAt: new Date().toISOString() };
  res.json({
    deleted: true,
    persistenceMode: 'preview-memory',
    message:
      'Preview session reset. In production deployment, Spring Boot performs a soft-delete and invalidates all active tokens.',
  });
});

app.post('/api/v1/evaluations/judge', aiRateLimiter, async (req: Request, res: Response) => {
  try {
    const body = req.body as {
      question?: unknown;
      responses?: unknown;
      judgeModelId?: unknown;
    };
    const question = typeof body.question === 'string' ? body.question.trim() : '';
    const judgeModelId =
      typeof body.judgeModelId === 'string' && body.judgeModelId.trim()
        ? body.judgeModelId.trim()
        : 'gemini-3.5-flash-lite';
    const responses = Array.isArray(body.responses)
      ? (body.responses as ProviderResponse[]).slice(0, 4)
      : [];

    if (!question || question.length > 8000) {
      res.status(400).json({ error: 'Provide the original question (1–8,000 characters).' });
      return;
    }
    if (responses.length === 0) {
      res.status(400).json({ error: 'At least one model response is required for evaluation.' });
      return;
    }

    const result = await runJudgeEvaluation(router, {
      question,
      responses,
      judgeModelId,
      evaluationType: 'JUDGE',
    });
    res.json(result);
  } catch (err) {
    const code = err instanceof Error ? err.message : 'JUDGE_ERROR';
    if (code === 'DAILY_QUOTA_EXCEEDED') {
      res.status(429).json({ error: 'Daily request quota reached. Try again tomorrow.' });
      return;
    }
    if (code === 'NO_RESPONSES_TO_EVALUATE') {
      res.status(400).json({ error: 'At least one successful model response is required.' });
      return;
    }
    if (code === 'JUDGE_INVALID_JSON') {
      res.status(502).json({ error: 'Judge model returned unstructured output. Please retry evaluation.' });
      return;
    }
    if (code === 'NO_VALID_MODELS_SELECTED') {
      res.status(400).json({ error: 'Selected judge model is not supported.' });
      return;
    }
    if (code === 'JUDGE_MODEL_UNAVAILABLE') {
      res.status(503).json({ error: 'Selected judge model is currently unavailable.' });
      return;
    }
    res.status(502).json({ error: 'Unable to complete AI Judge evaluation.' });
  }
});

app.post('/api/v1/debate/run', aiRateLimiter, async (req: Request, res: Response) => {
  try {
    const body = req.body as {
      question?: unknown;
      initialResponses?: unknown;
      judgeModelId?: unknown;
    };
    const question = typeof body.question === 'string' ? body.question.trim() : '';
    const judgeModelId =
      typeof body.judgeModelId === 'string' && body.judgeModelId.trim()
        ? body.judgeModelId.trim()
        : 'gemini-3.5-flash-lite';
    const initialResponses = Array.isArray(body.initialResponses)
      ? (body.initialResponses as ProviderResponse[]).slice(0, 2)
      : [];

    if (!question || question.length > 8000) {
      res.status(400).json({ error: 'Provide the original question (1–8,000 characters).' });
      return;
    }
    if (initialResponses.length === 0) {
      res.status(400).json({ error: 'Run an Arena query first before starting Debate Mode.' });
      return;
    }

    const result = await runBoundedDebate(router, {
      question,
      initialResponses,
      judgeModelId,
    });
    res.json(result);
  } catch (err) {
    const code = err instanceof Error ? err.message : 'DEBATE_ERROR';
    if (code === 'DAILY_QUOTA_EXCEEDED') {
      res.status(429).json({ error: 'Daily request quota reached. Debate Mode stopped safely.' });
      return;
    }
    if (code === 'NO_VALID_MODELS_SELECTED') {
      res.status(400).json({ error: 'Selected judge model is not supported.' });
      return;
    }
    res.status(502).json({ error: 'Unable to complete bounded debate.' });
  }
});

app.post('/api/v1/documents/analyze', aiRateLimiter, async (req: Request, res: Response) => {
  try {
    const body = req.body as {
      filename?: unknown;
      mimeType?: unknown;
      question?: unknown;
      mode?: unknown;
      textContent?: unknown;
      pdfBase64?: unknown;
    };

    const filename = typeof body.filename === 'string' ? body.filename : 'document.txt';
    const mimeType = typeof body.mimeType === 'string' ? body.mimeType : '';
    const mode = body.mode === 'summarize' ? 'summarize' : 'qa';
    const question = typeof body.question === 'string' ? body.question.trim() : '';

    if (mode === 'qa' && (!question || question.length > 4000)) {
      res.status(400).json({ error: 'Enter a question between 1 and 4,000 characters.' });
      return;
    }

    const activePlan = planManager.getActivePlan();
    const maxDocBytes = activePlan.maxDocSizeMb * 1024 * 1024;
    if (typeof body.pdfBase64 === 'string' && Math.floor((body.pdfBase64.length * 3) / 4) > maxDocBytes) {
      res.status(413).json({
        error: `${activePlan.name} plan supports documents up to ${activePlan.maxDocSizeMb} MB. Upgrade to Pro (₹20/month) for 10 MB uploads.`,
      });
      return;
    }
    if (typeof body.textContent === 'string' && Buffer.byteLength(body.textContent, 'utf8') > maxDocBytes) {
      res.status(413).json({
        error: `${activePlan.name} plan supports documents up to ${activePlan.maxDocSizeMb} MB. Upgrade to Pro (₹20/month) for 10 MB uploads.`,
      });
      return;
    }

    router.consumeQuota(1);

    const result = await analyzeDocument({
      filename,
      mimeType,
      mode,
      question,
      textContent: typeof body.textContent === 'string' ? body.textContent : undefined,
      pdfBase64: typeof body.pdfBase64 === 'string' ? body.pdfBase64 : undefined,
    });

    router.recordUsage({
      provider: 'gemini',
      modelId: result.modelUsed,
      requestType: 'DOC_QA',
      outcome: 'SUCCESS',
      latencyMs: result.latencyMs,
      inputTokens: Math.max(100, result.chunkCount * 350),
      outputTokens: Math.ceil(result.answer.length / 4),
    });

    res.json({ ...result, usage: router.getDailyUsage() });
  } catch (err) {
    const code = err instanceof Error ? err.message : 'DOC_ERROR';
    router.recordUsage({
      provider: 'gemini',
      modelId: 'gemini-3.5-flash-lite',
      requestType: 'DOC_QA',
      outcome: code === 'GEMINI_KEY_MISSING' ? 'UNCONFIGURED' : 'ERROR',
      latencyMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      errorCode: code,
    });

    if (code === 'DAILY_QUOTA_EXCEEDED') {
      res.status(429).json({ error: 'Daily request quota reached.' });
      return;
    }
    if (code === 'UNSUPPORTED_FILE_TYPE') {
      res.status(400).json({ error: 'Unsupported file type. Upload PDF, TXT, Markdown, or CSV.' });
      return;
    }
    if (code === 'INVALID_BASE64' || code === 'INVALID_PDF_HEADER') {
      res.status(400).json({ error: 'Uploaded file does not match a valid PDF header.' });
      return;
    }
    if (code === 'FILE_TOO_LARGE') {
      res.status(413).json({ error: 'File exceeds the 10 MB limit.' });
      return;
    }
    if (code === 'EMPTY_DOCUMENT') {
      res.status(400).json({ error: 'Document appears to be empty.' });
      return;
    }
    if (code === 'GEMINI_KEY_MISSING') {
      res.status(503).json({ error: 'GEMINI_API_KEY is not configured in Settings > Secrets.' });
      return;
    }
    res.status(502).json({ error: 'Unable to analyze document. Please verify the file and retry.' });
  }
});

app.post('/api/v1/media/tts', aiRateLimiter, async (req: Request, res: Response) => {
  const activePlan = planManager.getActivePlan();
  try {
    const body = req.body as {
      mode?: unknown;
      text?: unknown;
      voice?: unknown;
      language?: unknown;
      style?: unknown;
      speakers?: unknown;
    };
    const mode = body.mode === 'multi' ? 'multi' : 'single';
    if (mode === 'multi' && !activePlan.audioMultiSpeaker) {
      res.status(403).json({
        error: 'Multi-speaker screenplay & Voice Design TTS is a Pro feature (₹20/month).',
        code: 'PRO_PLAN_REQUIRED',
      });
      return;
    }

    planManager.consumeTts();
    const result = await generateSpeechTts({
      mode,
      text: typeof body.text === 'string' ? body.text : undefined,
      voice: typeof body.voice === 'string' ? body.voice : 'Kore',
      language: typeof body.language === 'string' ? body.language : 'en-US',
      style: typeof body.style === 'string' ? body.style : undefined,
      speakers: Array.isArray(body.speakers) ? (body.speakers as { speaker: string; voice: string; style?: string; text: string }[]) : undefined,
      allowMultiSpeaker: activePlan.audioMultiSpeaker,
      maxChars: activePlan.audioTtsMaxChars,
    });

    router.recordUsage({
      provider: 'gemini',
      modelId: result.modelUsed,
      requestType: 'AUDIO_TTS',
      outcome: 'SUCCESS',
      latencyMs: result.latencyMs,
      inputTokens: Math.ceil(result.charCount / 4),
      outputTokens: Math.ceil((result.audioBase64.length * 0.75) / 1000),
    });

    res.json({
      ...result,
      mediaUsage: planManager.getMediaUsage(),
    });
  } catch (err) {
    const code = err instanceof Error ? err.message : 'TTS_ERROR';
    router.recordUsage({
      provider: 'gemini',
      modelId: 'gemini-3.8-flash-lite-tts',
      requestType: 'AUDIO_TTS',
      outcome: code === 'GEMINI_KEY_MISSING' ? 'UNCONFIGURED' : 'ERROR',
      latencyMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      errorCode: code,
    });

    if (code === 'TTS_QUOTA_EXCEEDED') {
      res.status(429).json({
        error: `${activePlan.name} plan daily TTS limit reached (${activePlan.audioTtsDailyLimit}/day). Upgrade to Pro (₹20/month) for 100 clips/day.`,
        code: 'MEDIA_QUOTA_EXCEEDED',
      });
      return;
    }
    if (code === 'PRO_PLAN_REQUIRED') {
      res.status(403).json({
        error: 'Multi-speaker TTS requires Pro plan (₹20/month).',
        code: 'PRO_PLAN_REQUIRED',
      });
      return;
    }
    if (code === 'EMPTY_TTS_TEXT') {
      res.status(400).json({ error: 'Enter text to convert into speech.' });
      return;
    }
    if (code === 'TEXT_TOO_LONG') {
      res.status(400).json({
        error: `${activePlan.name} plan supports up to ${activePlan.audioTtsMaxChars.toLocaleString()} characters per clip. Upgrade to Pro (₹20/month) for 4,000 characters.`,
      });
      return;
    }
    if (code === 'INVALID_MULTI_SPEAKER_INPUT') {
      res.status(400).json({ error: 'Add at least two dialogue lines with distinct speaker names.' });
      return;
    }
    if (code === 'GEMINI_KEY_MISSING') {
      res.status(503).json({ error: 'GEMINI_API_KEY is not configured in Settings > Secrets.' });
      return;
    }
    if (code.includes('429') || code.includes('RESOURCE_EXHAUSTED')) {
      res.status(429).json({ error: 'Gemini audio rate limit reached. Wait briefly and retry.' });
      return;
    }
    if (code.includes('403') || code.includes('API_KEY_INVALID')) {
      res.status(403).json({ error: 'Gemini API key rejected. Check Settings > Secrets.' });
      return;
    }
    res.status(502).json({ error: 'Unable to generate speech audio right now. Please retry.' });
  }
});

app.post('/api/v1/media/transcribe', aiRateLimiter, async (req: Request, res: Response) => {
  const activePlan = planManager.getActivePlan();
  try {
    const body = req.body as {
      audioBase64?: unknown;
      mimeType?: unknown;
      promptHint?: unknown;
    };
    const audioBase64 = typeof body.audioBase64 === 'string' ? body.audioBase64 : '';
    const mimeType = typeof body.mimeType === 'string' ? body.mimeType : '';
    if (!audioBase64) {
      res.status(400).json({ error: 'Upload or record an audio clip first.' });
      return;
    }

    planManager.consumeTranscribe();
    const result = await transcribeAudio({
      audioBase64,
      mimeType,
      maxSizeMb: activePlan.audioMaxSizeMb,
      promptHint: typeof body.promptHint === 'string' ? body.promptHint : undefined,
    });

    router.recordUsage({
      provider: 'gemini',
      modelId: result.modelUsed,
      requestType: 'AUDIO_TRANSCRIBE',
      outcome: 'SUCCESS',
      latencyMs: result.latencyMs,
      inputTokens: Math.ceil(result.bytesProcessed / 1000),
      outputTokens: Math.ceil(result.transcript.length / 4),
    });

    res.json({
      ...result,
      mediaUsage: planManager.getMediaUsage(),
    });
  } catch (err) {
    const code = err instanceof Error ? err.message : 'TRANSCRIBE_ERROR';
    router.recordUsage({
      provider: 'gemini',
      modelId: 'gemini-3.5-transcribe',
      requestType: 'AUDIO_TRANSCRIBE',
      outcome: code === 'GEMINI_KEY_MISSING' ? 'UNCONFIGURED' : 'ERROR',
      latencyMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      errorCode: code,
    });

    if (code === 'TRANSCRIBE_QUOTA_EXCEEDED') {
      res.status(429).json({
        error: `${activePlan.name} plan daily transcription limit reached (${activePlan.audioTranscribeDailyLimit}/day). Upgrade to Pro (₹20/month) for 50/day.`,
        code: 'MEDIA_QUOTA_EXCEEDED',
      });
      return;
    }
    if (code === 'UNSUPPORTED_AUDIO_TYPE') {
      res.status(400).json({ error: 'Unsupported audio format. Upload MP3, WAV, WebM, OGG, M4A, or AAC.' });
      return;
    }
    if (code === 'FILE_TOO_LARGE') {
      res.status(413).json({
        error: `${activePlan.name} plan supports audio files up to ${activePlan.audioMaxSizeMb} MB. Upgrade to Pro (₹20/month) for 10 MB.`,
      });
      return;
    }
    if (code === 'INVALID_BASE64') {
      res.status(400).json({ error: 'Invalid audio file encoding.' });
      return;
    }
    if (code === 'GEMINI_KEY_MISSING') {
      res.status(503).json({ error: 'GEMINI_API_KEY is not configured in Settings > Secrets.' });
      return;
    }
    if (code.includes('429') || code.includes('RESOURCE_EXHAUSTED')) {
      res.status(429).json({ error: 'Gemini transcription rate limit reached. Wait briefly and retry.' });
      return;
    }
    res.status(502).json({ error: 'Unable to transcribe audio right now. Please retry.' });
  }
});

app.post('/api/v1/media/image-analyze', aiRateLimiter, async (req: Request, res: Response) => {
  const activePlan = planManager.getActivePlan();
  try {
    const body = req.body as {
      imageBase64?: unknown;
      mimeType?: unknown;
      prompt?: unknown;
    };
    const imageBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64 : '';
    const mimeType = typeof body.mimeType === 'string' ? body.mimeType : '';
    const prompt = typeof body.prompt === 'string' ? body.prompt : '';
    if (!imageBase64) {
      res.status(400).json({ error: 'Upload an image first.' });
      return;
    }

    planManager.consumeVision();
    const result = await analyzeImage({
      imageBase64,
      mimeType,
      prompt,
      model: activePlan.visionModel,
      maxSizeMb: activePlan.maxDocSizeMb,
    });

    router.recordUsage({
      provider: 'gemini',
      modelId: result.modelUsed,
      requestType: 'IMAGE_ANALYZE',
      outcome: 'SUCCESS',
      latencyMs: result.latencyMs,
      inputTokens: Math.max(250, Math.ceil(prompt.length / 4)),
      outputTokens: Math.ceil(result.answer.length / 4),
    });

    res.json({
      ...result,
      mediaUsage: planManager.getMediaUsage(),
    });
  } catch (err) {
    const code = err instanceof Error ? err.message : 'VISION_ERROR';
    router.recordUsage({
      provider: 'gemini',
      modelId: activePlan.visionModel,
      requestType: 'IMAGE_ANALYZE',
      outcome: code === 'GEMINI_KEY_MISSING' ? 'UNCONFIGURED' : 'ERROR',
      latencyMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      errorCode: code,
    });

    if (code === 'VISION_QUOTA_EXCEEDED') {
      res.status(429).json({
        error: `${activePlan.name} plan daily vision limit reached (${activePlan.visionDailyLimit}/day). Upgrade to Pro (₹20/month) for 50/day.`,
        code: 'MEDIA_QUOTA_EXCEEDED',
      });
      return;
    }
    if (code === 'UNSUPPORTED_IMAGE_TYPE') {
      res.status(400).json({ error: 'Unsupported image format. Upload PNG, JPEG, WebP, or GIF.' });
      return;
    }
    if (code === 'FILE_TOO_LARGE') {
      res.status(413).json({
        error: `${activePlan.name} plan supports images up to ${activePlan.maxDocSizeMb} MB. Upgrade to Pro (₹20/month) for 10 MB.`,
      });
      return;
    }
    if (code === 'INVALID_IMAGE_PROMPT') {
      res.status(400).json({ error: 'Enter a question or instruction (1–4,000 characters).' });
      return;
    }
    if (code === 'GEMINI_KEY_MISSING') {
      res.status(503).json({ error: 'GEMINI_API_KEY is not configured in Settings > Secrets.' });
      return;
    }
    if (code.includes('429') || code.includes('RESOURCE_EXHAUSTED')) {
      res.status(429).json({ error: 'Gemini vision rate limit reached. Wait briefly and retry.' });
      return;
    }
    res.status(502).json({ error: 'Unable to analyze image right now. Please retry.' });
  }
});

app.post('/api/v1/media/visualize', aiRateLimiter, async (req: Request, res: Response) => {
  const activePlan = planManager.getActivePlan();
  try {
    const body = req.body as {
      topic?: unknown;
      preferredType?: unknown;
    };
    const topic = typeof body.topic === 'string' ? body.topic.trim() : '';
    if (!topic || topic.length > 2000) {
      res.status(400).json({ error: 'Enter a topic or question between 1 and 2,000 characters.' });
      return;
    }
    const rawType = typeof body.preferredType === 'string' ? body.preferredType : 'auto';
    const preferredType: VisualDiagramType | 'auto' =
      rawType === 'flowchart' ||
      rawType === 'architecture' ||
      rawType === 'timeline' ||
      rawType === 'concept_map' ||
      rawType === 'comparison' ||
      rawType === 'bar_chart'
        ? rawType
        : 'auto';

    planManager.consumeVisual();
    const result = await generateVisualExplanation({
      topic,
      preferredType,
      model: activePlan.visionModel,
      maxNodes: activePlan.visualMaxNodes,
    });

    router.recordUsage({
      provider: 'gemini',
      modelId: result.modelUsed,
      requestType: 'VISUAL_EXPLAIN',
      outcome: 'SUCCESS',
      latencyMs: result.latencyMs,
      inputTokens: Math.max(120, Math.ceil(topic.length / 4)),
      outputTokens: Math.max(200, Math.ceil(JSON.stringify(result.blueprint).length / 4)),
    });

    res.json({
      ...result,
      mediaUsage: planManager.getMediaUsage(),
    });
  } catch (err) {
    const code = err instanceof Error ? err.message : 'VISUAL_ERROR';
    router.recordUsage({
      provider: 'gemini',
      modelId: activePlan.visionModel,
      requestType: 'VISUAL_EXPLAIN',
      outcome: code === 'GEMINI_KEY_MISSING' ? 'UNCONFIGURED' : 'ERROR',
      latencyMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      errorCode: code,
    });

    if (code === 'VISUAL_QUOTA_EXCEEDED') {
      res.status(429).json({
        error: `${activePlan.name} plan daily visual explanation limit reached (${activePlan.visualDailyLimit}/day). Upgrade to Pro (₹20/month) for 50/day.`,
        code: 'MEDIA_QUOTA_EXCEEDED',
      });
      return;
    }
    if (code === 'INVALID_VISUAL_TOPIC') {
      res.status(400).json({ error: 'Enter a valid topic between 1 and 2,000 characters.' });
      return;
    }
    if (code === 'GEMINI_KEY_MISSING') {
      res.status(503).json({ error: 'GEMINI_API_KEY is not configured in Settings > Secrets.' });
      return;
    }
    if (code.includes('429') || code.includes('RESOURCE_EXHAUSTED')) {
      res.status(429).json({ error: 'Gemini rate limit reached. Wait briefly and retry.' });
      return;
    }
    res.status(502).json({ error: 'Unable to generate visual explanation right now. Please try again.' });
  }
});

app.post('/api/v1/media/image-generate', aiRateLimiter, async (req: Request, res: Response) => {
  const activePlan = planManager.getActivePlan();
  try {
    const body = req.body as {
      prompt?: unknown;
      aspectRatio?: unknown;
      style?: unknown;
      seed?: unknown;
    };
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    if (!prompt || prompt.length > 600) {
      res.status(400).json({ error: 'Enter an image prompt between 1 and 600 characters.' });
      return;
    }

    const rawRatio = typeof body.aspectRatio === 'string' ? body.aspectRatio : '1:1';
    const aspectRatio: ImageAspectRatio =
      rawRatio === '16:9' || rawRatio === '9:16' || rawRatio === '4:3' ? rawRatio : '1:1';

    const validStyles: ImageStylePreset[] = [
      'photorealistic',
      'digital-art',
      'illustration',
      'infographic',
      'logo',
      '3d-render',
    ];
    const rawStyle = typeof body.style === 'string' ? body.style : 'digital-art';
    const style: ImageStylePreset = validStyles.includes(rawStyle as ImageStylePreset)
      ? (rawStyle as ImageStylePreset)
      : 'digital-art';

    const seed = typeof body.seed === 'number' && Number.isFinite(body.seed) ? body.seed : undefined;

    planManager.consumeImageGen();
    const result = await generateFreeImage({
      prompt,
      aspectRatio,
      style,
      seed,
      maxDimension: activePlan.imageGenMaxDim,
    });

    router.recordUsage({
      provider: result.providerUsed,
      modelId: result.providerUsed === 'pollinations' ? 'pollinations-free' : 'ai-horde-sd',
      requestType: 'IMAGE_GENERATE',
      outcome: 'SUCCESS',
      latencyMs: result.latencyMs,
      inputTokens: Math.ceil(prompt.length / 4),
      outputTokens: 0,
    });

    res.json({
      ...result,
      mediaUsage: planManager.getMediaUsage(),
    });
  } catch (err) {
    const code = err instanceof Error ? err.message : 'IMAGE_GEN_ERROR';
    router.recordUsage({
      provider: 'pollinations',
      modelId: 'free-image-router',
      requestType: 'IMAGE_GENERATE',
      outcome: 'ERROR',
      latencyMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      errorCode: code,
    });

    if (code === 'IMAGE_GEN_QUOTA_EXCEEDED') {
      res.status(429).json({
        error: `${activePlan.name} plan daily AI image limit reached (${activePlan.imageGenDailyLimit}/day). Upgrade to Pro (₹20/month) for 50/day.`,
        code: 'MEDIA_QUOTA_EXCEEDED',
      });
      return;
    }
    if (code === 'INVALID_IMAGE_PROMPT') {
      res.status(400).json({ error: 'Enter a valid image description (1–600 characters).' });
      return;
    }
    if (code === 'FREE_IMAGE_PROVIDERS_BUSY') {
      res.status(503).json({
        error: 'Free AI image generators are currently busy. Try again in a moment, or switch to Real Photo Search / Visual Diagrams for instant results.',
      });
      return;
    }
    res.status(502).json({ error: 'Unable to generate image right now. Please retry.' });
  }
});

app.post('/api/v1/media/image-search', aiRateLimiter, async (req: Request, res: Response) => {
  try {
    const body = req.body as { query?: unknown; limit?: unknown };
    const query = typeof body.query === 'string' ? body.query.trim() : '';
    if (!query || query.length > 120) {
      res.status(400).json({ error: 'Enter a search term between 1 and 120 characters.' });
      return;
    }
    const limit = typeof body.limit === 'number' && Number.isFinite(body.limit) ? body.limit : 6;
    const hits = await searchReferenceImages(query, limit);
    res.json({ query, hits });
  } catch {
    res.status(502).json({ error: 'Unable to search Wikimedia reference images right now.' });
  }
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(
      express.static(distDir, {
        maxAge: '1y',
        immutable: true,
        index: false,
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`NEXORA AI server running on http://localhost:${PORT}`);
  });

  const shutdown = (signal: string) => {
    console.log(`Received ${signal}, shutting down gracefully...`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
