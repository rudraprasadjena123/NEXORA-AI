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
import { PlanQuotaManager, SERVER_PLANS } from '../ai/plans';
import {
  decodeValidatedBase64,
  generateSpeechTts,
  normalizeAudioMime,
  normalizeImageMime,
} from '../ai/mediaService';
import { sanitizeVisualBlueprint } from '../ai/visualService';
import {
  RazorpayOrderStore,
  computeRazorpayPaymentSignature,
  computeRazorpayWebhookSignature,
  formatRazorpayOrderError,
  getRazorpayKeyMode,
  readEnvSecret,
  verifyRazorpayPaymentSignature,
  verifyRazorpayWebhookSignature,
} from '../ai/razorpayBilling';
import {
  detectImageMime,
  isAllowedHttpsImageUrl,
  resolveDimensions,
} from '../ai/imageGenService';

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

describe('Two-Plan System (Free ₹0 & Pro ₹20 INR)', () => {
  it('defines only FREE (₹0) and PRO (₹20 INR / 2000 paise) with expanded Pro limits', () => {
    const keys = Object.keys(SERVER_PLANS).sort();
    assert.deepEqual(keys, ['FREE', 'PRO']);

    assert.equal(SERVER_PLANS.FREE.priceInr, 0);
    assert.equal(SERVER_PLANS.FREE.amountPaise, 0);
    assert.equal(SERVER_PLANS.FREE.currency, 'INR');

    assert.equal(SERVER_PLANS.PRO.priceInr, 20);
    assert.equal(SERVER_PLANS.PRO.amountPaise, 2000);
    assert.equal(SERVER_PLANS.PRO.currency, 'INR');

    assert.ok(SERVER_PLANS.PRO.dailyRequestsLimit > SERVER_PLANS.FREE.dailyRequestsLimit);
    assert.ok(SERVER_PLANS.PRO.maxArenaModels > SERVER_PLANS.FREE.maxArenaModels);
    assert.ok(SERVER_PLANS.PRO.maxMultiAgentCount > SERVER_PLANS.FREE.maxMultiAgentCount);
    assert.ok(SERVER_PLANS.PRO.audioTtsDailyLimit > SERVER_PLANS.FREE.audioTtsDailyLimit);
    assert.ok(SERVER_PLANS.PRO.audioTranscribeDailyLimit > SERVER_PLANS.FREE.audioTranscribeDailyLimit);
    assert.ok(SERVER_PLANS.PRO.visionDailyLimit > SERVER_PLANS.FREE.visionDailyLimit);
    assert.equal(SERVER_PLANS.FREE.audioMultiSpeaker, false);
    assert.equal(SERVER_PLANS.PRO.audioMultiSpeaker, true);
  });

  it('enforces daily TTS, transcribe, and vision quotas and updates limits on upgrade/downgrade', () => {
    const manager = new PlanQuotaManager();
    assert.equal(manager.getTier(), 'FREE');
    assert.equal(manager.getBillingMode(), 'free');

    for (let i = 0; i < SERVER_PLANS.FREE.audioTtsDailyLimit; i += 1) {
      manager.consumeTts();
    }
    assert.throws(() => manager.consumeTts(), /TTS_QUOTA_EXCEEDED/);

    for (let i = 0; i < SERVER_PLANS.FREE.audioTranscribeDailyLimit; i += 1) {
      manager.consumeTranscribe();
    }
    assert.throws(() => manager.consumeTranscribe(), /TRANSCRIBE_QUOTA_EXCEEDED/);

    for (let i = 0; i < SERVER_PLANS.FREE.visionDailyLimit; i += 1) {
      manager.consumeVision();
    }
    assert.throws(() => manager.consumeVision(), /VISION_QUOTA_EXCEEDED/);

    manager.activatePro('preview-pro');
    assert.equal(manager.getTier(), 'PRO');
    assert.equal(manager.getBillingMode(), 'preview-pro');
    assert.doesNotThrow(() => manager.consumeTts());
    assert.doesNotThrow(() => manager.consumeTranscribe());
    assert.doesNotThrow(() => manager.consumeVision());

    manager.downgradeToFree();
    assert.equal(manager.getTier(), 'FREE');
    assert.equal(manager.getBillingMode(), 'free');
    assert.throws(() => manager.consumeTts(), /TTS_QUOTA_EXCEEDED/);
  });
});

describe('Media Service Validation & Gating', () => {
  it('normalizes audio and image MIME types safely', () => {
    assert.equal(normalizeAudioMime('audio/mp3; codecs=mp3'), 'audio/mpeg');
    assert.equal(normalizeAudioMime('audio/x-wav'), 'audio/wav');
    assert.equal(normalizeAudioMime('audio/webm;codecs=opus'), 'audio/webm');
    assert.equal(normalizeImageMime('image/jpg'), 'image/jpeg');
    assert.equal(normalizeImageMime(' IMAGE/PNG ; charset=utf-8'), 'image/png');
  });

  it('validates base64 payloads and enforces byte size ceilings', () => {
    const sample = Buffer.from('hello-audio').toString('base64');
    assert.equal(decodeValidatedBase64(sample, 100).toString('utf8'), 'hello-audio');
    assert.throws(() => decodeValidatedBase64('***bad***', 100), /INVALID_BASE64/);
    assert.throws(() => decodeValidatedBase64(sample, 4), /FILE_TOO_LARGE/);
  });

  it('blocks multi-speaker TTS when plan does not allow it', async () => {
    await assert.rejects(
      () =>
        generateSpeechTts({
          mode: 'multi',
          allowMultiSpeaker: false,
          maxChars: 400,
          speakers: [
            { speaker: 'A', voice: 'Kore', text: 'Hello' },
            { speaker: 'B', voice: 'Puck', text: 'Hi there' },
          ],
        }),
      /PRO_PLAN_REQUIRED/
    );
  });
});

describe('Visual Explanation Blueprint Sanitizer & Quota', () => {
  it('caps nodes, strips dangling edges, and enforces safe defaults', () => {
    const bp = sanitizeVisualBlueprint(
      {
        diagramType: 'architecture',
        title: 'RAG\nPipeline',
        summary: 'How retrieval augments answers.',
        nodes: [
          { id: 'n1', label: 'Query', subtitle: 'User prompt', group: 'input', step: 1 },
          { id: 'n2', label: 'Vector DB', subtitle: 'Top-k chunks', group: 'storage', step: 2 },
          { id: 'n3', label: 'LLM', subtitle: 'Synthesize', group: 'process', step: 3 },
          { id: 'n4', label: 'Extra Node', subtitle: 'Should drop on cap 3', group: 'output', step: 4 },
        ],
        edges: [
          { from: 'n1', to: 'n2', label: 'embed' },
          { from: 'n2', to: 'missing_id', label: 'should drop' },
          { from: 'n2', to: 'n3', label: 'context' },
        ],
        keyTakeaways: ['Grounding reduces hallucinations'],
      },
      'flowchart',
      3
    );

    assert.equal(bp.diagramType, 'architecture');
    assert.equal(bp.title, 'RAG Pipeline');
    assert.equal(bp.nodes.length, 3);
    assert.equal(bp.edges.length, 2);
    assert.equal(bp.keyTakeaways.length, 1);
  });

  it('validates bar_chart and comparison payloads and rejects empty ones', () => {
    const chart = sanitizeVisualBlueprint(
      {
        diagramType: 'bar_chart',
        title: 'Sort Ops',
        unit: 'ops',
        chartData: [
          { label: 'Bubble', value: 10000, note: 'O(n^2)' },
          { label: 'Merge', value: 664, note: 'O(n log n)' },
        ],
      },
      'bar_chart',
      6
    );
    assert.equal(chart.chartData.length, 2);
    assert.throws(
      () => sanitizeVisualBlueprint({ diagramType: 'bar_chart', title: 'Empty', chartData: [] }, 'bar_chart', 6),
      /VISUAL_EMPTY_CHART/
    );
    assert.throws(
      () => sanitizeVisualBlueprint({ diagramType: 'comparison', title: 'Empty', comparisonRows: [] }, 'comparison', 6),
      /VISUAL_EMPTY_COMPARISON/
    );
  });

  it('enforces daily visual explanation limits per plan', () => {
    const manager = new PlanQuotaManager();
    for (let i = 0; i < SERVER_PLANS.FREE.visualDailyLimit; i += 1) {
      manager.consumeVisual();
    }
    assert.throws(() => manager.consumeVisual(), /VISUAL_QUOTA_EXCEEDED/);

    manager.activatePro('razorpay-active', { paymentId: 'pay_test123', orderId: 'order_test123' });
    assert.doesNotThrow(() => manager.consumeVisual());
    assert.equal(manager.getSubscription()?.paymentId, 'pay_test123');
    assert.equal(manager.getSubscription()?.amountInr, 20);
  });
});

describe('Razorpay Payment & Webhook Verification', () => {
  it('verifies valid HMAC-SHA256 payment signatures and rejects tampered ones', () => {
    const secret = 'test_secret_key_only';
    const orderId = 'order_ABC123';
    const paymentId = 'pay_XYZ789';
    const validSig = computeRazorpayPaymentSignature(orderId, paymentId, secret);

    assert.equal(
      verifyRazorpayPaymentSignature({ orderId, paymentId, signature: validSig, keySecret: secret }),
      true
    );
    assert.equal(
      verifyRazorpayPaymentSignature({ orderId, paymentId, signature: 'deadbeef', keySecret: secret }),
      false
    );
    assert.equal(
      verifyRazorpayPaymentSignature({ orderId, paymentId: 'pay_TAMPERED', signature: validSig, keySecret: secret }),
      false
    );
    assert.equal(
      verifyRazorpayPaymentSignature({ orderId, paymentId, signature: validSig, keySecret: 'wrong_secret' }),
      false
    );
  });

  it('verifies raw-body Razorpay webhook signatures', () => {
    const webhookSecret = 'whsec_test_123';
    const rawBody = Buffer.from(JSON.stringify({ event: 'payment.captured', amount: 2000 }), 'utf8');
    const validSig = computeRazorpayWebhookSignature(rawBody, webhookSecret);

    assert.equal(verifyRazorpayWebhookSignature(rawBody, validSig, webhookSecret), true);
    assert.equal(verifyRazorpayWebhookSignature(Buffer.from('{"event":"tampered"}'), validSig, webhookSecret), false);
    assert.equal(verifyRazorpayWebhookSignature(rawBody, validSig, 'other_secret'), false);
  });

  it('rejects forged order amounts/currencies and handles idempotent payment marking', () => {
    const store = new RazorpayOrderStore();
    assert.throws(
      () => store.registerOrder({ orderId: 'order_bad_amt', amountPaise: 100, currency: 'INR', receipt: 'r1' }),
      /INVALID_ORDER_AMOUNT/
    );
    assert.throws(
      () => store.registerOrder({ orderId: 'order_bad_cur', amountPaise: 2000, currency: 'USD', receipt: 'r2' }),
      /INVALID_ORDER_AMOUNT/
    );

    store.registerOrder({ orderId: 'order_valid', amountPaise: 2000, currency: 'INR', receipt: 'r3' });
    const first = store.markOrderPaid('order_valid', 'pay_1');
    const second = store.markOrderPaid('order_valid', 'pay_1');

    assert.equal(first.alreadyProcessed, false);
    assert.equal(second.alreadyProcessed, true);
    assert.equal(store.isPaymentProcessed('pay_1'), true);
    assert.throws(() => store.markOrderPaid('order_unknown', 'pay_2'), /ORDER_NOT_FOUND/);
  });

  it('strips accidental quotes from secrets, classifies key mode, and sanitizes Razorpay error messages', () => {
    const prevId = process.env.RAZORPAY_KEY_ID;
    const prevSec = process.env.RAZORPAY_KEY_SECRET;
    try {
      process.env.RAZORPAY_KEY_ID = ' "rzp_test_123456" ';
      process.env.RAZORPAY_KEY_SECRET = "'sec_example'";
      assert.equal(readEnvSecret('RAZORPAY_KEY_ID'), 'rzp_test_123456');
      assert.equal(readEnvSecret('RAZORPAY_KEY_SECRET'), 'sec_example');
      assert.equal(getRazorpayKeyMode(), 'test');

      process.env.RAZORPAY_KEY_ID = 'rzp_live_123456';
      assert.equal(getRazorpayKeyMode(), 'live');

      process.env.RAZORPAY_KEY_ID = 'not_a_key';
      assert.equal(getRazorpayKeyMode(), 'invalid-prefix');

      const authMsg = formatRazorpayOrderError(
        401,
        JSON.stringify({ error: { code: 'BAD_REQUEST_ERROR', description: 'Authentication failed' } })
      );
      assert.match(authMsg, /HTTP 401/);

      const redactedMsg = formatRazorpayOrderError(
        400,
        JSON.stringify({ error: { description: 'Bad key rzp_live_SECRETVALUE999 in request' } })
      );
      assert.ok(!redactedMsg.includes('SECRETVALUE999'));
      assert.ok(redactedMsg.includes('[key]'));
    } finally {
      if (prevId === undefined) delete process.env.RAZORPAY_KEY_ID;
      else process.env.RAZORPAY_KEY_ID = prevId;
      if (prevSec === undefined) delete process.env.RAZORPAY_KEY_SECRET;
      else process.env.RAZORPAY_KEY_SECRET = prevSec;
    }
  });
});

describe('Free Image Generation & Reference Search Helpers', () => {
  it('resolves safe aspect-ratio dimensions aligned to multiples of 64', () => {
    assert.deepEqual(resolveDimensions('1:1', 768), { width: 768, height: 768 });
    assert.deepEqual(resolveDimensions('16:9', 1024), { width: 1024, height: 576 });
    assert.deepEqual(resolveDimensions('9:16', 1024), { width: 576, height: 1024 });
    assert.deepEqual(resolveDimensions('4:3', 768), { width: 768, height: 576 });
    assert.deepEqual(resolveDimensions('1:1', 2048), { width: 1024, height: 1024 });
    assert.deepEqual(resolveDimensions('1:1', 200), { width: 512, height: 512 });
  });

  it('detects JPEG, PNG, and WebP magic bytes and rejects invalid payloads', () => {
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16)]);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(16)]);
    const webp = Buffer.concat([Buffer.from('RIFF\x00\x00\x00\x00WEBP'), Buffer.alloc(16)]);
    const htmlErr = Buffer.from('<html><body>rate limit</body></html>');

    assert.equal(detectImageMime(jpeg), 'image/jpeg');
    assert.equal(detectImageMime(png), 'image/png');
    assert.equal(detectImageMime(webp), 'image/webp');
    assert.equal(detectImageMime(htmlErr), null);
    assert.equal(detectImageMime(Buffer.from('tiny')), null);
  });

  it('allows public HTTPS image URLs and blocks HTTP, loopback, and private IPs', () => {
    assert.equal(isAllowedHttpsImageUrl('https://upload.wikimedia.org/wikipedia/commons/a/a9/Example.jpg'), true);
    assert.equal(isAllowedHttpsImageUrl('http://upload.wikimedia.org/a.jpg'), false);
    assert.equal(isAllowedHttpsImageUrl('https://localhost/img.png'), false);
    assert.equal(isAllowedHttpsImageUrl('https://127.0.0.1/img.png'), false);
    assert.equal(isAllowedHttpsImageUrl('https://169.254.169.254/latest/meta-data'), false);
    assert.equal(isAllowedHttpsImageUrl('https://10.0.0.5/secret.png'), false);
    assert.equal(isAllowedHttpsImageUrl('https://192.168.1.10/cam.jpg'), false);
    assert.equal(isAllowedHttpsImageUrl('https://172.16.0.4/internal.png'), false);
    assert.equal(isAllowedHttpsImageUrl('not-a-url'), false);
  });

  it('enforces daily free AI image quotas and expands limits on Pro', () => {
    const manager = new PlanQuotaManager();
    for (let i = 0; i < SERVER_PLANS.FREE.imageGenDailyLimit; i += 1) {
      manager.consumeImageGen();
    }
    assert.throws(() => manager.consumeImageGen(), /IMAGE_GEN_QUOTA_EXCEEDED/);

    const usage = manager.getMediaUsage();
    assert.equal(usage.imageGenUsed, SERVER_PLANS.FREE.imageGenDailyLimit);
    assert.equal(usage.imageGenLimit, SERVER_PLANS.FREE.imageGenDailyLimit);

    manager.activatePro('preview-pro');
    assert.doesNotThrow(() => manager.consumeImageGen());
    assert.equal(manager.getMediaUsage().imageGenLimit, SERVER_PLANS.PRO.imageGenDailyLimit);
  });
});



