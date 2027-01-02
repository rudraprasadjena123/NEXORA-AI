import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { ModelRouter } from './server/ai/modelRouter';
import { runBoundedDebate, runJudgeEvaluation } from './server/ai/judgeEngine';
import { analyzeDocument } from './server/ai/documentService';
import { SERVER_PLANS } from './server/ai/plans';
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
} from './server/ai/razorpayBilling';
import { SubscriptionAuthority } from './server/ai/subscriptionAuthority';
import { createBillingRouter } from './server/ai/billingRoutes';
import { defaultFirebaseTokenVerifier, type VerifiedAuthUser } from './server/ai/authVerifier';
import { defaultAuditLogger } from './server/ai/securityAudit';
import {
  apiNotFoundHandler,
  createRejectSpoofedFieldsMiddleware,
  createRequireAuthMiddleware,
  createSafeErrorHandler,
  getRequestId,
  getVerifiedAuthUser,
  requestContextMiddleware,
} from './server/ai/securityMiddleware';
import {
  generateFreeImage,
  searchReferenceImages,
  type ImageAspectRatio,
  type ImageStylePreset,
} from './server/ai/imageGenService';
import {
  SlidingWindowRateLimiter,
  createPerUserRateLimitMiddleware,
  createRateLimitMiddleware,
} from './server/middleware/rateLimiter';
import type { ProviderKey, ProviderResponse, TaskCategory } from './server/ai/types';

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
const subscriptionAuthority = new SubscriptionAuthority();
const razorpayOrders = new RazorpayOrderStore();
// Keep shared router quota high so SubscriptionAuthority strictly enforces per-user daily limits.
router.setDailyLimit(100_000);

const onRateLimitDenied = (req: Request, uid: string, retryAfterSeconds: number) => {
  defaultAuditLogger.record({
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
};

const requireAuth = createRequireAuthMiddleware(defaultFirebaseTokenVerifier, defaultAuditLogger);
const rejectSpoofed = createRejectSpoofedFieldsMiddleware(defaultAuditLogger);
const publicRateLimiter = createRateLimitMiddleware(new SlidingWindowRateLimiter(120, 60_000));
const readRateLimiter = createPerUserRateLimitMiddleware(
  new SlidingWindowRateLimiter(60, 60_000),
  onRateLimitDenied
);
const aiRateLimiter = createPerUserRateLimitMiddleware(
  new SlidingWindowRateLimiter(20, 60_000),
  onRateLimitDenied
);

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

const profilesByUid = new Map<string, PreviewProfile>();

function getOrCreateProfile(user: VerifiedAuthUser): PreviewProfile {
  const existing = profilesByUid.get(user.uid);
  if (existing) return existing;
  const created: PreviewProfile = {
    id: user.uid,
    fullName: (user.name || user.email?.split('@')[0] || 'Workspace User').slice(0, 120),
    email: user.email || '',
    defaultTaskCategory: 'general',
    theme: 'light',
    plan: subscriptionAuthority.getActivePlan(user.uid).tier,
    updatedAt: new Date().toISOString(),
  };
  profilesByUid.set(user.uid, created);
  return created;
}

function sanitizeResponses(input: unknown, maxItems: number): ProviderResponse[] {
  if (!Array.isArray(input)) return [];
  const validProviders = new Set<ProviderKey>(['gemini', 'groq', 'openrouter', 'openai', 'anthropic']);
  const validStatuses = new Set(['SUCCESS', 'ERROR', 'TIMEOUT', 'RATE_LIMITED', 'UNCONFIGURED']);
  const out: ProviderResponse[] = [];
  for (const raw of input.slice(0, maxItems)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    const modelId = typeof item.modelId === 'string' ? item.modelId.trim().slice(0, 80) : '';
    const rawProvider = typeof item.provider === 'string' ? item.provider.trim().toLowerCase() : 'gemini';
    const provider: ProviderKey = validProviders.has(rawProvider as ProviderKey)
      ? (rawProvider as ProviderKey)
      : 'gemini';
    const modelDisplayName =
      typeof item.modelDisplayName === 'string' ? item.modelDisplayName.trim().slice(0, 80) : modelId;
    const status = typeof item.status === 'string' && validStatuses.has(item.status) ? item.status : 'ERROR';
    const text = typeof item.text === 'string' ? item.text.slice(0, 24_000) : '';
    if (!modelId) continue;
    out.push({
      modelId,
      provider,
      modelDisplayName,
      status: status as ProviderResponse['status'],
      text,
      latencyMs: typeof item.latencyMs === 'number' && Number.isFinite(item.latencyMs) ? Math.max(0, item.latencyMs) : 0,
      inputTokens:
        typeof item.inputTokens === 'number' && Number.isFinite(item.inputTokens) ? Math.max(0, item.inputTokens) : 0,
      outputTokens:
        typeof item.outputTokens === 'number' && Number.isFinite(item.outputTokens) ? Math.max(0, item.outputTokens) : 0,
    });
  }
  return out;
}

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(requestContextMiddleware);
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.length > 0 && ALLOWED_ORIGINS.includes(origin.replace(/\/+$/, ''))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Request-Id');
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

// Public health check — accessible without login, contains zero user data
app.get('/api/v1/health', publicRateLimiter, async (_req: Request, res: Response) => {
  const providers = await router.getProviderHealthList(false);
  const healthyProviders = providers.filter((p) => p.status === 'HEALTHY').length;
  res.json({
    status: 'UP',
    uptimeSeconds: Math.floor(process.uptime()),
    healthyProviders,
    totalProviders: providers.length,
  });
});

// Public provider catalog — accessible without login, contains zero user data
app.get('/api/v1/providers', publicRateLimiter, async (req: Request, res: Response) => {
  try {
    const forceRefresh = req.query.refresh === 'true';
    const providers = await router.getProviderHealthList(forceRefresh);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ providers });
  } catch {
    res.status(500).json({ error: 'Unable to check provider availability.' });
  }
});

// Authenticated per-user usage summary — strictly scoped to verified UID
app.get(
  '/api/v1/usage/summary',
  requireAuth,
  readRateLimiter,
  rejectSpoofed,
  (req: Request, res: Response) => {
    const authUser = getVerifiedAuthUser(req)!;
    res.setHeader('Cache-Control', 'no-store');
    res.json(subscriptionAuthority.getUserUsageSummary(authUser.uid));
  }
);

app.use(
  '/api/v1/plans',
  createBillingRouter({
    authority: subscriptionAuthority,
    orders: razorpayOrders,
    audit: defaultAuditLogger,
    getDailyUsage: (uid) =>
      uid
        ? subscriptionAuthority.getDailyUsage(uid)
        : { used: 0, limit: SERVER_PLANS.FREE.dailyRequestsLimit },
    onPlanTierChanged: (uid, tier) => {
      const existing = profilesByUid.get(uid);
      if (existing) {
        profilesByUid.set(uid, { ...existing, plan: tier, updatedAt: new Date().toISOString() });
      }
    },
  })
);

app.post(
  '/api/v1/arena/ask',
  requireAuth,
  rejectSpoofed,
  aiRateLimiter,
  async (req: Request, res: Response) => {
    const authUser = getVerifiedAuthUser(req)!;
    try {
      const body = (req.body ?? {}) as {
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

      const snapshot = subscriptionAuthority.getSnapshot(authUser.uid);
      const activePlan = snapshot.activePlan;
      const modelIds = Array.isArray(body.modelIds)
        ? body.modelIds.filter((id): id is string => typeof id === 'string').slice(0, 8)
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

      subscriptionAuthority.consumeDailyRequest(authUser.uid, 1);

      const result = await router.askArena({
        prompt,
        taskCategory,
        modelIds,
        autoRoute,
        idempotencyKey,
      });

      for (const r of result.responses) {
        subscriptionAuthority.recordUserUsage(authUser.uid, {
          provider: r.provider,
          modelId: r.modelId,
          requestType: 'ARENA',
          outcome: r.status,
          latencyMs: r.latencyMs,
          inputTokens: r.inputTokens ?? 0,
          outputTokens: r.outputTokens ?? 0,
          ...(r.errorCode ? { errorCode: r.errorCode } : {}),
        });
      }

      const userUsage = subscriptionAuthority.getDailyUsage(authUser.uid);
      defaultAuditLogger.record({
        requestId: getRequestId(req),
        category: 'AI',
        action: 'arena.ask',
        outcome: 'SUCCESS',
        uid: authUser.uid,
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 200,
        detail: `models=${result.responses.length}`,
      });

      res.json({
        ...result,
        dailyUsed: userUsage.used,
        dailyLimit: userUsage.limit,
      });
    } catch (err) {
      const code = err instanceof Error ? err.message : 'UNKNOWN';
      if (code === 'DAILY_QUOTA_EXCEEDED') {
        defaultAuditLogger.record({
          requestId: getRequestId(req),
          category: 'QUOTA',
          action: 'arena.daily_quota_exceeded',
          outcome: 'DENIED',
          uid: authUser.uid,
          method: req.method,
          path: req.originalUrl || req.path,
          statusCode: 429,
        });
        res.status(429).json({
          error: 'Daily request quota reached for your account. Upgrade to Pro or try again tomorrow.',
          code: 'DAILY_QUOTA_EXCEEDED',
        });
        return;
      }
      if (code === 'NO_VALID_MODELS_SELECTED') {
        res.status(400).json({ error: 'Select at least one supported AI model.' });
        return;
      }
      res.status(500).json({ error: 'Unable to process Arena request.' });
    }
  }
);

app.post(
  '/api/v1/arena/stream',
  requireAuth,
  rejectSpoofed,
  aiRateLimiter,
  async (req: Request, res: Response) => {
    const authUser = getVerifiedAuthUser(req)!;
    const body = (req.body ?? {}) as {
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

    const snapshot = subscriptionAuthority.getSnapshot(authUser.uid);
    const activePlan = snapshot.activePlan;
    const modelIds = Array.isArray(body.modelIds)
      ? body.modelIds.filter((id): id is string => typeof id === 'string').slice(0, 8)
      : undefined;

    if (modelIds && modelIds.length > activePlan.maxArenaModels) {
      res.status(403).json({
        error: `${activePlan.name} plan allows up to ${activePlan.maxArenaModels} models per query. Upgrade to Pro (₹20/month) to compare up to 4 models.`,
        code: 'PRO_PLAN_REQUIRED',
      });
      return;
    }

    try {
      subscriptionAuthority.consumeDailyRequest(authUser.uid, 1);
    } catch {
      defaultAuditLogger.record({
        requestId: getRequestId(req),
        category: 'QUOTA',
        action: 'arena.stream_quota_exceeded',
        outcome: 'DENIED',
        uid: authUser.uid,
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 429,
      });
      res.status(429).json({
        error: 'Daily request quota reached for your account. Upgrade to Pro or try again tomorrow.',
        code: 'DAILY_QUOTA_EXCEEDED',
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
        (event) => {
          if (event.type === 'meta') {
            const userUsage = subscriptionAuthority.getDailyUsage(authUser.uid);
            writeEvent({
              ...event,
              dailyUsed: userUsage.used,
              dailyLimit: userUsage.limit,
            });
            return;
          }
          if (event.type === 'model.done') {
            const r = event.response;
            subscriptionAuthority.recordUserUsage(authUser.uid, {
              provider: r.provider,
              modelId: r.modelId,
              requestType: 'ARENA',
              outcome: r.status,
              latencyMs: r.latencyMs,
              inputTokens: r.inputTokens ?? 0,
              outputTokens: r.outputTokens ?? 0,
              ...(r.errorCode ? { errorCode: r.errorCode } : {}),
            });
            writeEvent(event);
            return;
          }
          if (event.type === 'complete') {
            const userUsage = subscriptionAuthority.getDailyUsage(authUser.uid);
            writeEvent({
              ...event,
              result: {
                ...event.result,
                dailyUsed: userUsage.used,
                dailyLimit: userUsage.limit,
              },
            });
            return;
          }
          writeEvent(event);
        },
        abortController.signal
      );
      defaultAuditLogger.record({
        requestId: getRequestId(req),
        category: 'AI',
        action: 'arena.stream',
        outcome: 'SUCCESS',
        uid: authUser.uid,
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 200,
      });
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
  }
);

app.get(
  '/api/v1/profile',
  requireAuth,
  readRateLimiter,
  rejectSpoofed,
  (req: Request, res: Response) => {
    const authUser = getVerifiedAuthUser(req)!;
    const profile = getOrCreateProfile(authUser);
    const snapshot = subscriptionAuthority.getSnapshot(authUser.uid);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ...profile,
      plan: snapshot.activePlan.tier,
      planTier: snapshot.activePlan.tier,
      billingMode: snapshot.billingMode,
      usage: subscriptionAuthority.getDailyUsage(authUser.uid),
      mediaUsage: snapshot.mediaUsage,
      persistenceMode: 'preview-memory',
    });
  }
);

app.put(
  '/api/v1/profile',
  requireAuth,
  readRateLimiter,
  rejectSpoofed,
  (req: Request, res: Response) => {
    const authUser = getVerifiedAuthUser(req)!;
    const current = getOrCreateProfile(authUser);
    const body = (req.body ?? {}) as {
      fullName?: unknown;
      defaultTaskCategory?: unknown;
      theme?: unknown;
    };
    const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : current.fullName;
    if (!fullName || fullName.length > 120) {
      res.status(400).json({ error: 'Display name must be between 1 and 120 characters.' });
      return;
    }
    const rawTask =
      typeof body.defaultTaskCategory === 'string'
        ? body.defaultTaskCategory
        : current.defaultTaskCategory;
    const defaultTaskCategory: TaskCategory = VALID_TASKS.includes(rawTask as TaskCategory)
      ? (rawTask as TaskCategory)
      : current.defaultTaskCategory;
    const rawTheme = typeof body.theme === 'string' ? body.theme : current.theme;
    const theme: PreviewProfile['theme'] =
      rawTheme === 'light' || rawTheme === 'dark' || rawTheme === 'system'
        ? rawTheme
        : current.theme;

    const snapshot = subscriptionAuthority.getSnapshot(authUser.uid);
    const updated: PreviewProfile = {
      ...current,
      fullName,
      defaultTaskCategory,
      theme,
      plan: snapshot.activePlan.tier,
      updatedAt: new Date().toISOString(),
    };
    profilesByUid.set(authUser.uid, updated);

    defaultAuditLogger.record({
      requestId: getRequestId(req),
      category: 'PROFILE',
      action: 'profile.updated',
      outcome: 'SUCCESS',
      uid: authUser.uid,
      method: req.method,
      path: req.originalUrl || req.path,
      statusCode: 200,
    });

    res.json({
      ...updated,
      usage: subscriptionAuthority.getDailyUsage(authUser.uid),
      mediaUsage: snapshot.mediaUsage,
      persistenceMode: 'preview-memory',
    });
  }
);

app.put(
  '/api/v1/profile/password',
  requireAuth,
  readRateLimiter,
  rejectSpoofed,
  (req: Request, res: Response) => {
    const authUser = getVerifiedAuthUser(req)!;
    const body = (req.body ?? {}) as { currentPassword?: unknown; newPassword?: unknown };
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
    defaultAuditLogger.record({
      requestId: getRequestId(req),
      category: 'PROFILE',
      action: 'profile.password_validated',
      outcome: 'SUCCESS',
      uid: authUser.uid,
      method: req.method,
      path: req.originalUrl || req.path,
      statusCode: 200,
    });
    res.json({
      updated: true,
      persistenceMode: 'preview-memory',
      message:
        'Password validated. In production deployment, Spring Boot + MySQL 8 securely hashes and persists password updates via BCrypt.',
    });
  }
);

app.delete(
  '/api/v1/profile',
  requireAuth,
  readRateLimiter,
  rejectSpoofed,
  (req: Request, res: Response) => {
    const authUser = getVerifiedAuthUser(req)!;
    const body = (req.body ?? {}) as { confirmed?: unknown };
    if (body?.confirmed !== true) {
      res.status(400).json({ error: 'Account deletion must be explicitly confirmed.' });
      return;
    }
    profilesByUid.delete(authUser.uid);
    defaultAuditLogger.record({
      requestId: getRequestId(req),
      category: 'PROFILE',
      action: 'profile.deleted',
      outcome: 'SUCCESS',
      uid: authUser.uid,
      method: req.method,
      path: req.originalUrl || req.path,
      statusCode: 200,
    });
    res.json({
      deleted: true,
      persistenceMode: 'preview-memory',
      message:
        'Preview session reset. In production deployment, Spring Boot performs a soft-delete and invalidates all active tokens.',
    });
  }
);

app.post(
  '/api/v1/evaluations/judge',
  requireAuth,
  rejectSpoofed,
  aiRateLimiter,
  async (req: Request, res: Response) => {
    const authUser = getVerifiedAuthUser(req)!;
    try {
      const body = (req.body ?? {}) as {
        question?: unknown;
        responses?: unknown;
        judgeModelId?: unknown;
      };
      const question = typeof body.question === 'string' ? body.question.trim() : '';
      const judgeModelId =
        typeof body.judgeModelId === 'string' && body.judgeModelId.trim()
          ? body.judgeModelId.trim().slice(0, 80)
          : 'gemini-3.5-flash-lite';
      const responses = sanitizeResponses(body.responses, 4);

      if (!question || question.length > 8000) {
        res.status(400).json({ error: 'Provide the original question (1–8,000 characters).' });
        return;
      }
      if (responses.length === 0) {
        res.status(400).json({ error: 'At least one model response is required for evaluation.' });
        return;
      }

      subscriptionAuthority.consumeDailyRequest(authUser.uid, 1);

      const result = await runJudgeEvaluation(router, {
        question,
        responses,
        judgeModelId,
        evaluationType: 'JUDGE',
      });
      subscriptionAuthority.recordUserUsage(authUser.uid, {
        provider: 'gemini',
        modelId: judgeModelId,
        requestType: 'JUDGE',
        outcome: 'SUCCESS',
        latencyMs: 0,
        inputTokens: Math.ceil(question.length / 4),
        outputTokens: Math.ceil(JSON.stringify(result.evaluation).length / 4),
      });
      const userUsage = subscriptionAuthority.getDailyUsage(authUser.uid);
      defaultAuditLogger.record({
        requestId: getRequestId(req),
        category: 'AI',
        action: 'evaluations.judge',
        outcome: 'SUCCESS',
        uid: authUser.uid,
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 200,
      });
      res.json({ ...result, dailyUsed: userUsage.used, dailyLimit: userUsage.limit });
    } catch (err) {
      const code = err instanceof Error ? err.message : 'JUDGE_ERROR';
      if (code === 'DAILY_QUOTA_EXCEEDED') {
        res.status(429).json({
          error: 'Daily request quota reached for your account. Try again tomorrow.',
          code: 'DAILY_QUOTA_EXCEEDED',
        });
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
  }
);

app.post(
  '/api/v1/debate/run',
  requireAuth,
  rejectSpoofed,
  aiRateLimiter,
  async (req: Request, res: Response) => {
    const authUser = getVerifiedAuthUser(req)!;
    try {
      const body = (req.body ?? {}) as {
        question?: unknown;
        initialResponses?: unknown;
        judgeModelId?: unknown;
      };
      const question = typeof body.question === 'string' ? body.question.trim() : '';
      const judgeModelId =
        typeof body.judgeModelId === 'string' && body.judgeModelId.trim()
          ? body.judgeModelId.trim().slice(0, 80)
          : 'gemini-3.5-flash-lite';
      const initialResponses = sanitizeResponses(body.initialResponses, 2);

      if (!question || question.length > 8000) {
        res.status(400).json({ error: 'Provide the original question (1–8,000 characters).' });
        return;
      }
      if (initialResponses.length === 0) {
        res.status(400).json({ error: 'Run an Arena query first before starting Debate Mode.' });
        return;
      }

      subscriptionAuthority.consumeDailyRequest(authUser.uid, 1);

      const result = await runBoundedDebate(router, {
        question,
        initialResponses,
        judgeModelId,
      });
      subscriptionAuthority.recordUserUsage(authUser.uid, {
        provider: 'gemini',
        modelId: judgeModelId,
        requestType: 'DEBATE',
        outcome: 'SUCCESS',
        latencyMs: 0,
        inputTokens: Math.ceil(question.length / 4),
        outputTokens: Math.ceil(JSON.stringify(result).length / 4),
      });
      const userUsage = subscriptionAuthority.getDailyUsage(authUser.uid);
      defaultAuditLogger.record({
        requestId: getRequestId(req),
        category: 'AI',
        action: 'debate.run',
        outcome: 'SUCCESS',
        uid: authUser.uid,
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 200,
      });
      res.json({ ...result, dailyUsed: userUsage.used, dailyLimit: userUsage.limit });
    } catch (err) {
      const code = err instanceof Error ? err.message : 'DEBATE_ERROR';
      if (code === 'DAILY_QUOTA_EXCEEDED') {
        res.status(429).json({
          error: 'Daily request quota reached for your account. Debate Mode stopped safely.',
          code: 'DAILY_QUOTA_EXCEEDED',
        });
        return;
      }
      if (code === 'NO_VALID_MODELS_SELECTED') {
        res.status(400).json({ error: 'Selected judge model is not supported.' });
        return;
      }
      res.status(502).json({ error: 'Unable to complete bounded debate.' });
    }
  }
);

app.post(
  '/api/v1/documents/analyze',
  requireAuth,
  rejectSpoofed,
  aiRateLimiter,
  async (req: Request, res: Response) => {
    const authUser = getVerifiedAuthUser(req)!;
    try {
      const body = (req.body ?? {}) as {
        filename?: unknown;
        mimeType?: unknown;
        question?: unknown;
        mode?: unknown;
        textContent?: unknown;
        pdfBase64?: unknown;
      };

      const filename = typeof body.filename === 'string' ? body.filename.slice(0, 200) : 'document.txt';
      const mimeType = typeof body.mimeType === 'string' ? body.mimeType.slice(0, 120) : '';
      const mode = body.mode === 'summarize' ? 'summarize' : 'qa';
      const question = typeof body.question === 'string' ? body.question.trim() : '';

      if (mode === 'qa' && (!question || question.length > 4000)) {
        res.status(400).json({ error: 'Enter a question between 1 and 4,000 characters.' });
        return;
      }

      const activePlan = subscriptionAuthority.getActivePlan(authUser.uid);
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

      subscriptionAuthority.consumeDailyRequest(authUser.uid, 1);

      const result = await analyzeDocument({
        filename,
        mimeType,
        mode,
        question,
        textContent: typeof body.textContent === 'string' ? body.textContent : undefined,
        pdfBase64: typeof body.pdfBase64 === 'string' ? body.pdfBase64 : undefined,
      });

      subscriptionAuthority.recordUserUsage(authUser.uid, {
        provider: 'gemini',
        modelId: result.modelUsed,
        requestType: 'DOC_QA',
        outcome: 'SUCCESS',
        latencyMs: result.latencyMs,
        inputTokens: Math.max(100, result.chunkCount * 350),
        outputTokens: Math.ceil(result.answer.length / 4),
      });
      defaultAuditLogger.record({
        requestId: getRequestId(req),
        category: 'DOCUMENT',
        action: 'documents.analyze',
        outcome: 'SUCCESS',
        uid: authUser.uid,
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 200,
      });

      res.json({ ...result, usage: subscriptionAuthority.getDailyUsage(authUser.uid) });
    } catch (err) {
      const code = err instanceof Error ? err.message : 'DOC_ERROR';
      subscriptionAuthority.recordUserUsage(authUser.uid, {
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
        res.status(429).json({
          error: 'Daily request quota reached for your account.',
          code: 'DAILY_QUOTA_EXCEEDED',
        });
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
  }
);

app.post(
  '/api/v1/media/tts',
  requireAuth,
  rejectSpoofed,
  aiRateLimiter,
  async (req: Request, res: Response) => {
    const authUser = getVerifiedAuthUser(req)!;
    const activePlan = subscriptionAuthority.getActivePlan(authUser.uid);
    try {
      const body = (req.body ?? {}) as {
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

      subscriptionAuthority.consumeDailyRequest(authUser.uid, 1);
      subscriptionAuthority.consumeMedia(authUser.uid, 'tts');
      const result = await generateSpeechTts({
        mode,
        text: typeof body.text === 'string' ? body.text : undefined,
        voice: typeof body.voice === 'string' ? body.voice : 'Kore',
        language: typeof body.language === 'string' ? body.language : 'en-US',
        style: typeof body.style === 'string' ? body.style : undefined,
        speakers: Array.isArray(body.speakers)
          ? (body.speakers as { speaker: string; voice: string; style?: string; text: string }[])
          : undefined,
        allowMultiSpeaker: activePlan.audioMultiSpeaker,
        maxChars: activePlan.audioTtsMaxChars,
      });

      subscriptionAuthority.recordUserUsage(authUser.uid, {
        provider: 'gemini',
        modelId: result.modelUsed,
        requestType: 'AUDIO_TTS',
        outcome: 'SUCCESS',
        latencyMs: result.latencyMs,
        inputTokens: Math.ceil(result.charCount / 4),
        outputTokens: Math.ceil((result.audioBase64.length * 0.75) / 1000),
      });
      defaultAuditLogger.record({
        requestId: getRequestId(req),
        category: 'MEDIA',
        action: 'media.tts',
        outcome: 'SUCCESS',
        uid: authUser.uid,
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 200,
      });

      res.json({
        ...result,
        mediaUsage: subscriptionAuthority.getSnapshot(authUser.uid).mediaUsage,
        usage: subscriptionAuthority.getDailyUsage(authUser.uid),
      });
    } catch (err) {
      const code = err instanceof Error ? err.message : 'TTS_ERROR';
      subscriptionAuthority.recordUserUsage(authUser.uid, {
        provider: 'gemini',
        modelId: 'gemini-3.8-flash-lite-tts',
        requestType: 'AUDIO_TTS',
        outcome: code === 'GEMINI_KEY_MISSING' ? 'UNCONFIGURED' : 'ERROR',
        latencyMs: 0,
        inputTokens: 0,
        outputTokens: 0,
        errorCode: code,
      });

      if (code === 'DAILY_QUOTA_EXCEEDED') {
        res.status(429).json({
          error: 'Daily request quota reached for your account.',
          code: 'DAILY_QUOTA_EXCEEDED',
        });
        return;
      }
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
  }
);

app.post(
  '/api/v1/media/transcribe',
  requireAuth,
  rejectSpoofed,
  aiRateLimiter,
  async (req: Request, res: Response) => {
    const authUser = getVerifiedAuthUser(req)!;
    const activePlan = subscriptionAuthority.getActivePlan(authUser.uid);
    try {
      const body = (req.body ?? {}) as {
        audioBase64?: unknown;
        mimeType?: unknown;
        promptHint?: unknown;
      };
      const audioBase64 = typeof body.audioBase64 === 'string' ? body.audioBase64 : '';
      const mimeType = typeof body.mimeType === 'string' ? body.mimeType.slice(0, 120) : '';
      if (!audioBase64) {
        res.status(400).json({ error: 'Upload or record an audio clip first.' });
        return;
      }

      subscriptionAuthority.consumeDailyRequest(authUser.uid, 1);
      subscriptionAuthority.consumeMedia(authUser.uid, 'transcribe');
      const result = await transcribeAudio({
        audioBase64,
        mimeType,
        maxSizeMb: activePlan.audioMaxSizeMb,
        promptHint: typeof body.promptHint === 'string' ? body.promptHint.slice(0, 500) : undefined,
      });

      subscriptionAuthority.recordUserUsage(authUser.uid, {
        provider: 'gemini',
        modelId: result.modelUsed,
        requestType: 'AUDIO_TRANSCRIBE',
        outcome: 'SUCCESS',
        latencyMs: result.latencyMs,
        inputTokens: Math.ceil(result.bytesProcessed / 1000),
        outputTokens: Math.ceil(result.transcript.length / 4),
      });
      defaultAuditLogger.record({
        requestId: getRequestId(req),
        category: 'MEDIA',
        action: 'media.transcribe',
        outcome: 'SUCCESS',
        uid: authUser.uid,
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 200,
      });

      res.json({
        ...result,
        mediaUsage: subscriptionAuthority.getSnapshot(authUser.uid).mediaUsage,
        usage: subscriptionAuthority.getDailyUsage(authUser.uid),
      });
    } catch (err) {
      const code = err instanceof Error ? err.message : 'TRANSCRIBE_ERROR';
      subscriptionAuthority.recordUserUsage(authUser.uid, {
        provider: 'gemini',
        modelId: 'gemini-3.5-transcribe',
        requestType: 'AUDIO_TRANSCRIBE',
        outcome: code === 'GEMINI_KEY_MISSING' ? 'UNCONFIGURED' : 'ERROR',
        latencyMs: 0,
        inputTokens: 0,
        outputTokens: 0,
        errorCode: code,
      });

      if (code === 'DAILY_QUOTA_EXCEEDED') {
        res.status(429).json({
          error: 'Daily request quota reached for your account.',
          code: 'DAILY_QUOTA_EXCEEDED',
        });
        return;
      }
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
  }
);

app.post(
  '/api/v1/media/image-analyze',
  requireAuth,
  rejectSpoofed,
  aiRateLimiter,
  async (req: Request, res: Response) => {
    const authUser = getVerifiedAuthUser(req)!;
    const activePlan = subscriptionAuthority.getActivePlan(authUser.uid);
    try {
      const body = (req.body ?? {}) as {
        imageBase64?: unknown;
        mimeType?: unknown;
        prompt?: unknown;
      };
      const imageBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64 : '';
      const mimeType = typeof body.mimeType === 'string' ? body.mimeType.slice(0, 120) : '';
      const prompt = typeof body.prompt === 'string' ? body.prompt : '';
      if (!imageBase64) {
        res.status(400).json({ error: 'Upload an image first.' });
        return;
      }

      subscriptionAuthority.consumeDailyRequest(authUser.uid, 1);
      subscriptionAuthority.consumeMedia(authUser.uid, 'vision');
      const result = await analyzeImage({
        imageBase64,
        mimeType,
        prompt,
        model: activePlan.visionModel,
        maxSizeMb: activePlan.maxDocSizeMb,
      });

      subscriptionAuthority.recordUserUsage(authUser.uid, {
        provider: 'gemini',
        modelId: result.modelUsed,
        requestType: 'IMAGE_ANALYZE',
        outcome: 'SUCCESS',
        latencyMs: result.latencyMs,
        inputTokens: Math.max(250, Math.ceil(prompt.length / 4)),
        outputTokens: Math.ceil(result.answer.length / 4),
      });
      defaultAuditLogger.record({
        requestId: getRequestId(req),
        category: 'MEDIA',
        action: 'media.image_analyze',
        outcome: 'SUCCESS',
        uid: authUser.uid,
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 200,
      });

      res.json({
        ...result,
        mediaUsage: subscriptionAuthority.getSnapshot(authUser.uid).mediaUsage,
        usage: subscriptionAuthority.getDailyUsage(authUser.uid),
      });
    } catch (err) {
      const code = err instanceof Error ? err.message : 'VISION_ERROR';
      subscriptionAuthority.recordUserUsage(authUser.uid, {
        provider: 'gemini',
        modelId: activePlan.visionModel,
        requestType: 'IMAGE_ANALYZE',
        outcome: code === 'GEMINI_KEY_MISSING' ? 'UNCONFIGURED' : 'ERROR',
        latencyMs: 0,
        inputTokens: 0,
        outputTokens: 0,
        errorCode: code,
      });

      if (code === 'DAILY_QUOTA_EXCEEDED') {
        res.status(429).json({
          error: 'Daily request quota reached for your account.',
          code: 'DAILY_QUOTA_EXCEEDED',
        });
        return;
      }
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
  }
);

app.post(
  '/api/v1/media/visualize',
  requireAuth,
  rejectSpoofed,
  aiRateLimiter,
  async (req: Request, res: Response) => {
    const authUser = getVerifiedAuthUser(req)!;
    const activePlan = subscriptionAuthority.getActivePlan(authUser.uid);
    try {
      const body = (req.body ?? {}) as {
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

      subscriptionAuthority.consumeDailyRequest(authUser.uid, 1);
      subscriptionAuthority.consumeMedia(authUser.uid, 'visual');
      const result = await generateVisualExplanation({
        topic,
        preferredType,
        model: activePlan.visionModel,
        maxNodes: activePlan.visualMaxNodes,
      });

      subscriptionAuthority.recordUserUsage(authUser.uid, {
        provider: 'gemini',
        modelId: result.modelUsed,
        requestType: 'VISUAL_EXPLAIN',
        outcome: 'SUCCESS',
        latencyMs: result.latencyMs,
        inputTokens: Math.max(120, Math.ceil(topic.length / 4)),
        outputTokens: Math.max(200, Math.ceil(JSON.stringify(result.blueprint).length / 4)),
      });
      defaultAuditLogger.record({
        requestId: getRequestId(req),
        category: 'MEDIA',
        action: 'media.visualize',
        outcome: 'SUCCESS',
        uid: authUser.uid,
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 200,
      });

      res.json({
        ...result,
        mediaUsage: subscriptionAuthority.getSnapshot(authUser.uid).mediaUsage,
        usage: subscriptionAuthority.getDailyUsage(authUser.uid),
      });
    } catch (err) {
      const code = err instanceof Error ? err.message : 'VISUAL_ERROR';
      subscriptionAuthority.recordUserUsage(authUser.uid, {
        provider: 'gemini',
        modelId: activePlan.visionModel,
        requestType: 'VISUAL_EXPLAIN',
        outcome: code === 'GEMINI_KEY_MISSING' ? 'UNCONFIGURED' : 'ERROR',
        latencyMs: 0,
        inputTokens: 0,
        outputTokens: 0,
        errorCode: code,
      });

      if (code === 'DAILY_QUOTA_EXCEEDED') {
        res.status(429).json({
          error: 'Daily request quota reached for your account.',
          code: 'DAILY_QUOTA_EXCEEDED',
        });
        return;
      }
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
  }
);

app.post(
  '/api/v1/media/image-generate',
  requireAuth,
  rejectSpoofed,
  aiRateLimiter,
  async (req: Request, res: Response) => {
    const authUser = getVerifiedAuthUser(req)!;
    const activePlan = subscriptionAuthority.getActivePlan(authUser.uid);
    try {
      const body = (req.body ?? {}) as {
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

      subscriptionAuthority.consumeDailyRequest(authUser.uid, 1);
      subscriptionAuthority.consumeMedia(authUser.uid, 'imageGen');
      const result = await generateFreeImage({
        prompt,
        aspectRatio,
        style,
        seed,
        maxDimension: activePlan.imageGenMaxDim,
      });

      subscriptionAuthority.recordUserUsage(authUser.uid, {
        provider: result.providerUsed,
        modelId: result.providerUsed === 'pollinations' ? 'pollinations-free' : 'ai-horde-sd',
        requestType: 'IMAGE_GENERATE',
        outcome: 'SUCCESS',
        latencyMs: result.latencyMs,
        inputTokens: Math.ceil(prompt.length / 4),
        outputTokens: 0,
      });
      defaultAuditLogger.record({
        requestId: getRequestId(req),
        category: 'MEDIA',
        action: 'media.image_generate',
        outcome: 'SUCCESS',
        uid: authUser.uid,
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 200,
      });

      res.json({
        ...result,
        mediaUsage: subscriptionAuthority.getSnapshot(authUser.uid).mediaUsage,
        usage: subscriptionAuthority.getDailyUsage(authUser.uid),
      });
    } catch (err) {
      const code = err instanceof Error ? err.message : 'IMAGE_GEN_ERROR';
      subscriptionAuthority.recordUserUsage(authUser.uid, {
        provider: 'pollinations',
        modelId: 'free-image-router',
        requestType: 'IMAGE_GENERATE',
        outcome: 'ERROR',
        latencyMs: 0,
        inputTokens: 0,
        outputTokens: 0,
        errorCode: code,
      });

      if (code === 'DAILY_QUOTA_EXCEEDED') {
        res.status(429).json({
          error: 'Daily request quota reached for your account.',
          code: 'DAILY_QUOTA_EXCEEDED',
        });
        return;
      }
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
  }
);

app.post(
  '/api/v1/media/image-search',
  requireAuth,
  rejectSpoofed,
  aiRateLimiter,
  async (req: Request, res: Response) => {
    const authUser = getVerifiedAuthUser(req)!;
    try {
      const body = (req.body ?? {}) as { query?: unknown; limit?: unknown };
      const query = typeof body.query === 'string' ? body.query.trim() : '';
      if (!query || query.length > 120) {
        res.status(400).json({ error: 'Enter a search term between 1 and 120 characters.' });
        return;
      }
      const limit =
        typeof body.limit === 'number' && Number.isFinite(body.limit)
          ? Math.min(Math.max(1, Math.round(body.limit)), 12)
          : 6;
      const hits = await searchReferenceImages(query, limit);
      defaultAuditLogger.record({
        requestId: getRequestId(req),
        category: 'MEDIA',
        action: 'media.image_search',
        outcome: 'SUCCESS',
        uid: authUser.uid,
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 200,
      });
      res.json({ query, hits });
    } catch {
      res.status(502).json({ error: 'Unable to search Wikimedia reference images right now.' });
    }
  }
);

// Clean JSON 404 for unknown API endpoints
app.use('/api/*', apiNotFoundHandler);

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

  app.use(createSafeErrorHandler(defaultAuditLogger));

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
