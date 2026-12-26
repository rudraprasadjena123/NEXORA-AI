import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import zlib from 'zlib';
import { ModelRouter } from './server/ai/modelRouter';
import { runBoundedDebate, runJudgeEvaluation } from './server/ai/judgeEngine';
import { analyzeDocument } from './server/ai/documentService';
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
  plan: 'Free Tier (Multi-Model)',
  updatedAt: new Date().toISOString(),
};

let previewProfile: PreviewProfile = { ...DEFAULT_PREVIEW_PROFILE };

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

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
app.use('/api/v1', (req, res, next) => {
  if (req.path === '/arena/stream') {
    next();
    return;
  }
  const acceptEncoding = String(req.headers['accept-encoding'] ?? '');
  if (!acceptEncoding.includes('gzip')) {
    next();
    return;
  }
  const originalJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    const serialized = JSON.stringify(body);
    if (serialized.length < 1024 || res.headersSent) {
      return originalJson(body);
    }
    zlib.gzip(Buffer.from(serialized, 'utf8'), (err, compressed) => {
      if (err || res.headersSent) {
        originalJson(body);
        return;
      }
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Content-Length', String(compressed.length));
      res.end(compressed);
    });
    return res;
  }) as typeof res.json;
  next();
});
app.use('/api/v1/documents/analyze', express.json({ limit: '14mb' }));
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
  res.json(router.getUsageSummary());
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

    const modelIds = Array.isArray(body.modelIds)
      ? body.modelIds.filter((id): id is string => typeof id === 'string')
      : undefined;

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

  const modelIds = Array.isArray(body.modelIds)
    ? body.modelIds.filter((id): id is string => typeof id === 'string')
    : undefined;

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
    usage: router.getDailyUsage(),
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
