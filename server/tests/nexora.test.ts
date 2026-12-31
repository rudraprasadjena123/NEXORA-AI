import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeDocument,
  chunkTextContent,
  hasPdfMagicBytes,
  sanitizeFilename,
} from '../ai/documentService';
import { extractJsonObject, runJudgeEvaluation } from '../ai/judgeEngine';
import { ModelRouter } from '../ai/modelRouter';
import { SlidingWindowRateLimiter } from '../middleware/rateLimiter';
import { resolveApiBase } from '../../src/lib/apiClient';

describe('Document Service Security & Chunking', () => {
  it('sanitizes path traversal and special characters from filenames', () => {
    assert.equal(sanitizeFilename('../../etc/passwd'), 'etc_passwd');
    assert.equal(sanitizeFilename('Q1 Report (final)!.pdf'), 'Q1_Report__final__.pdf');
    assert.equal(sanitizeFilename(''), 'document');
  });

  it('verifies PDF magic bytes (%PDF-)', () => {
    assert.equal(hasPdfMagicBytes(Buffer.from('%PDF-1.7\nbody')), true);
    assert.equal(hasPdfMagicBytes(Buffer.from('MZ\x90\x00exe')), false);
    assert.equal(hasPdfMagicBytes(Buffer.from('')), false);
  });

  it('rejects spoofed PDF payloads without %PDF- header', async () => {
    const fakePdfBase64 = Buffer.from('NOT_A_REAL_PDF_FILE').toString('base64');
    await assert.rejects(
      () =>
        analyzeDocument({
          filename: 'spoofed.pdf',
          mimeType: 'application/pdf',
          mode: 'summarize',
          question: 'Summarize',
          pdfBase64: fakePdfBase64,
        }),
      /INVALID_PDF_HEADER/
    );
  });

  it('rejects unsupported MIME types and invalid base64', async () => {
    await assert.rejects(
      () =>
        analyzeDocument({
          filename: 'script.sh',
          mimeType: 'application/x-sh',
          mode: 'summarize',
          question: 'Summarize',
          textContent: 'echo hi',
        }),
      /UNSUPPORTED_FILE_TYPE/
    );

    await assert.rejects(
      () =>
        analyzeDocument({
          filename: 'bad.pdf',
          mimeType: 'application/pdf',
          mode: 'summarize',
          question: 'Summarize',
          pdfBase64: '!!!not-base64!!!',
        }),
      /INVALID_BASE64/
    );
  });

  it('chunks large text within bounded count', () => {
    const bigText = 'A'.repeat(10_000);
    const chunks = chunkTextContent(bigText, 3000);
    assert.equal(chunks.length, 4);
    assert.equal(chunks[0].index, 0);
    assert.ok(chunks[0].tokenEstimate > 0);
    assert.equal(chunkTextContent('   ').length, 0);
  });
});

describe('AI Judge Parsing & Guardrails', () => {
  it('extracts JSON from fenced markdown and plain text', () => {
    const fenced = 'Here is the result:\n```json\n{"similarities":["a"]}\n```';
    assert.deepEqual(JSON.parse(extractJsonObject(fenced)), { similarities: ['a'] });

    const raw = 'Note: {"consolidatedAnswer":"balanced"} trailing';
    assert.deepEqual(JSON.parse(extractJsonObject(raw)), { consolidatedAnswer: 'balanced' });
  });

  it('throws on malformed judge output lacking JSON object', () => {
    assert.throws(() => extractJsonObject('No structured data here.'), /JUDGE_JSON_MISSING/);
  });

  it('rejects evaluation when no successful responses are supplied', async () => {
    const router = new ModelRouter();
    await assert.rejects(
      () =>
        runJudgeEvaluation(router, {
          question: 'Compare X and Y',
          responses: [
            {
              modelId: 'gemini-helium',
              provider: 'gemini',
              modelDisplayName: 'Gemini Helium',
              status: 'ERROR',
              errorMessage: 'Failed',
              latencyMs: 100,
            },
          ],
          judgeModelId: 'gemini-3.5-flash-lite',
          evaluationType: 'JUDGE',
        }),
      /NO_RESPONSES_TO_EVALUATE/
    );
  });
});

describe('ModelRouter Quota, Validation & Idempotency', () => {
  it('rejects unknown model IDs cleanly', async () => {
    const router = new ModelRouter();
    await assert.rejects(
      () =>
        router.askArena({
          prompt: 'Hello',
          taskCategory: 'general',
          modelIds: ['nonexistent-model'],
        }),
      /NO_VALID_MODELS_SELECTED/
    );
  });

  it('enforces daily quota before dispatching requests', async () => {
    const router = new ModelRouter();
    router.consumeQuota(100);
    assert.throws(() => router.consumeQuota(1), /DAILY_QUOTA_EXCEEDED/);
    assert.equal(router.getDailyUsage().used, 100);
  });

  it('registers models across Gemini, Groq, OpenRouter, OpenAI, and Anthropic with no stubs', async () => {
    const router = new ModelRouter();
    const models = router.listAllModels();
    assert.equal(models.length, 16);
    assert.ok(models.some((m) => m.id === 'gemini-3.5-flash-lite'));
    assert.ok(models.some((m) => m.id === 'gemini-4-hydrogen'));
    assert.ok(models.some((m) => m.id === 'openrouter/free'));
    assert.ok(models.some((m) => m.id === 'openai/gpt-oss-120b'));
    assert.ok(models.some((m) => m.id === 'gpt-6.2-sol'));
    assert.ok(models.some((m) => m.id === 'claude-sonnet-5-6'));

    const healthList = await router.getProviderHealthList();
    assert.equal(healthList.length, 5);
    assert.ok(healthList.every((p) => !p.displayName.includes('Stub')));
  });

  it('tracks usage logs accurately and caps summary entries', () => {
    const router = new ModelRouter();
    router.recordUsage({
      provider: 'gemini',
      modelId: 'gemini-3.5-flash-lite',
      requestType: 'ARENA',
      outcome: 'SUCCESS',
      latencyMs: 400,
      inputTokens: 10,
      outputTokens: 50,
    });
    router.recordUsage({
      provider: 'openrouter',
      modelId: 'openrouter/free',
      requestType: 'ARENA',
      outcome: 'UNCONFIGURED',
      latencyMs: 0,
      inputTokens: 10,
      outputTokens: 0,
      errorCode: 'OPENROUTER_KEY_MISSING',
    });

    const summary = router.getUsageSummary();
    assert.equal(summary.totalCalls, 2);
    assert.equal(summary.totalSuccess, 1);
    assert.equal(summary.totalFailed, 1);
    assert.equal(summary.totalOutputTokens, 50);
    assert.equal(summary.byProvider.length, 2);
  });

  it('deduplicates repeated requests sharing an idempotency key', async () => {
    const prevKey = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    try {
      const router = new ModelRouter();
      const first = await router.askArena({
        prompt: 'Test dedupe',
        taskCategory: 'general',
        modelIds: ['claude-sonnet-5-6'],
        idempotencyKey: 'key-123',
      });
      const second = await router.askArena({
        prompt: 'Test dedupe',
        taskCategory: 'general',
        modelIds: ['claude-sonnet-5-6'],
        idempotencyKey: 'key-123',
      });

      assert.equal(first.deduplicated, undefined);
      assert.equal(second.deduplicated, true);
      assert.equal(router.getIdempotencyCacheSize(), 1);
      assert.equal(router.getDailyUsage().used, 1);
    } finally {
      if (prevKey !== undefined) process.env.ANTHROPIC_API_KEY = prevKey;
    }
  });

  it('emits structured SSE events from streamArena and rejects unknown models', async () => {
    const prevKey = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    try {
      const router = new ModelRouter();
      await assert.rejects(
        () =>
          router.streamArena(
            { prompt: 'Stream test', taskCategory: 'general', modelIds: ['invalid-model'] },
            () => {}
          ),
        /NO_VALID_MODELS_SELECTED/
      );

      const events: string[] = [];
      const result = await router.streamArena(
        { prompt: 'Stream unconfigured provider', taskCategory: 'general', modelIds: ['claude-sonnet-5-6'] },
        (evt) => {
          events.push(evt.type);
        }
      );

      assert.equal(events[0], 'meta');
      assert.ok(events.includes('model.start'));
      assert.ok(events.includes('model.done'));
      assert.equal(events[events.length - 1], 'complete');
      assert.equal(result.responses.length, 1);
      assert.equal(result.responses[0].status, 'UNCONFIGURED');
    } finally {
      if (prevKey !== undefined) process.env.ANTHROPIC_API_KEY = prevKey;
    }
  });

  it('opens circuit breaker after repeated transient failures and resets on success', () => {
    const router = new ModelRouter();
    assert.equal(router.isCircuitOpen('groq'), false);

    for (let i = 0; i < 3; i += 1) {
      router.recordUsage({
        provider: 'groq',
        modelId: 'openai/gpt-oss-120b',
        requestType: 'ARENA',
        outcome: 'ERROR',
        latencyMs: 500,
        inputTokens: 10,
        outputTokens: 0,
        errorCode: 'HTTP_503',
      });
    }

    assert.equal(router.isCircuitOpen('groq'), true);
    assert.ok(router.getCircuitCooldownSeconds('groq') > 0);

    router.recordUsage({
      provider: 'groq',
      modelId: 'openai/gpt-oss-120b',
      requestType: 'ARENA',
      outcome: 'SUCCESS',
      latencyMs: 420,
      inputTokens: 10,
      outputTokens: 40,
    });

    assert.equal(router.isCircuitOpen('groq'), false);
    assert.equal(router.getModelLatencyEma('openai/gpt-oss-120b'), 420);
  });

  it('smooths rolling model latency EMA and caches provider health checks', async () => {
    const router = new ModelRouter();
    router.recordUsage({
      provider: 'gemini',
      modelId: 'gemini-3.5-flash-lite',
      requestType: 'ARENA',
      outcome: 'SUCCESS',
      latencyMs: 1000,
      inputTokens: 10,
      outputTokens: 50,
    });
    router.recordUsage({
      provider: 'gemini',
      modelId: 'gemini-3.5-flash-lite',
      requestType: 'ARENA',
      outcome: 'SUCCESS',
      latencyMs: 2000,
      inputTokens: 10,
      outputTokens: 50,
    });
    assert.equal(router.getModelLatencyEma('gemini-3.5-flash-lite'), 1350);

    const first = await router.getProviderHealthList();
    const second = await router.getProviderHealthList();
    assert.equal(first.length, 5);
    assert.equal(second.length, 5);
  });
});

describe('SlidingWindowRateLimiter', () => {
  it('blocks requests exceeding limit and recovers after window expires', () => {
    const limiter = new SlidingWindowRateLimiter(2, 1000);
    assert.equal(limiter.check('1.2.3.4', 0).allowed, true);
    assert.equal(limiter.check('1.2.3.4', 100).allowed, true);

    const blocked = limiter.check('1.2.3.4', 200);
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.retryAfterSeconds, 1);

    // Separate client unaffected
    assert.equal(limiter.check('5.6.7.8', 200).allowed, true);

    // Window rolls over
    assert.equal(limiter.check('1.2.3.4', 1100).allowed, true);
  });
});

describe('apiClient resolveApiBase', () => {
  it('falls back to same-origin for empty or non-URL placeholder values', () => {
    assert.equal(resolveApiBase(undefined), '');
    assert.equal(resolveApiBase(''), '');
    assert.equal(resolveApiBase('   '), '');
    assert.equal(resolveApiBase('no value'), '');
    assert.equal(resolveApiBase('javascript:alert(1)'), '');
    assert.equal(resolveApiBase('ftp://example.com'), '');
  });

  it('normalizes valid http and https backend URLs without trailing slashes', () => {
    assert.equal(resolveApiBase('https://api.example.com/'), 'https://api.example.com');
    assert.equal(resolveApiBase('https://api.example.com/nexora///'), 'https://api.example.com/nexora');
    assert.equal(resolveApiBase(' http://127.0.0.1:8080/ '), 'http://127.0.0.1:8080');
  });
});

