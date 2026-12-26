import type { AIProvider, ModelInfo, ProviderHealth, ProviderRequest, ProviderResponse } from './types';

const GROQ_BASE_URL = 'https://api.groq.com/openai/v1/chat/completions';

const ALL_TASKS: ModelInfo['capabilities'] = [
  'general',
  'coding',
  'reasoning',
  'writing',
  'education',
  'summarization',
];

const GROQ_MODELS: Omit<ModelInfo, 'configured'>[] = [
  {
    id: 'openai/gpt-oss-120b',
    provider: 'groq',
    displayName: 'GPT-OSS 120B (Groq)',
    contextWindow: 128_000,
    capabilities: ALL_TASKS,
    supportsStreaming: true,
    tier: 'free-key',
    speedHint: 'Fast (~500 tok/s)',
  },
  {
    id: 'openai/gpt-oss-20b',
    provider: 'groq',
    displayName: 'GPT-OSS 20B (Groq)',
    contextWindow: 128_000,
    capabilities: ALL_TASKS,
    supportsStreaming: true,
    tier: 'free-key',
    speedHint: 'Ultra-fast (~1000 tok/s)',
  },
  {
    id: 'qwen/qwen3.8-27b',
    provider: 'groq',
    displayName: 'Qwen 3.8 27B (Groq)',
    contextWindow: 128_000,
    capabilities: ALL_TASKS,
    supportsStreaming: true,
    tier: 'free-key',
    speedHint: 'Fast instruction model',
  },
];

export class GroqProvider implements AIProvider {
  readonly providerKey = 'groq' as const;
  readonly displayName = 'Groq Cloud (Free Key)';

  listModels(): ModelInfo[] {
    const configured = Boolean(process.env.GROQ_API_KEY?.trim());
    return GROQ_MODELS.map((m) => ({ ...m, configured }));
  }

  async checkAvailability(): Promise<ProviderHealth> {
    const configured = Boolean(process.env.GROQ_API_KEY?.trim());
    return {
      provider: this.providerKey,
      displayName: this.displayName,
      status: configured ? 'HEALTHY' : 'UNCONFIGURED',
      detail: configured
        ? 'Connected via server-side GROQ_API_KEY (3 free-tier models active).'
        : 'Optional free key: set GROQ_API_KEY in server secrets (console.groq.com) for 3 fast open-weight models.',
      models: this.listModels(),
    };
  }

  async generate(request: ProviderRequest): Promise<ProviderResponse> {
    const modelMeta = GROQ_MODELS.find((m) => m.id === request.model) ?? GROQ_MODELS[0];
    const start = Date.now();
    const apiKey = process.env.GROQ_API_KEY?.trim();

    if (!apiKey) {
      return {
        modelId: modelMeta.id,
        provider: this.providerKey,
        modelDisplayName: modelMeta.displayName,
        status: 'UNCONFIGURED',
        errorCode: 'GROQ_KEY_MISSING',
        errorMessage: 'Add a free GROQ_API_KEY in server secrets (Settings > Secrets) to enable Groq models.',
        latencyMs: Date.now() - start,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs);

    try {
      const res = await fetch(GROQ_BASE_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        signal: controller.signal,
        body: JSON.stringify({
          model: modelMeta.id,
          messages: [
            {
              role: 'system',
              content:
                request.systemInstruction ||
                'Provide a clear, well-structured, factual answer. Note uncertainty honestly when present.',
            },
            { role: 'user', content: request.prompt },
          ],
          temperature: 0.4,
        }),
      });

      if (res.status === 429) {
        return {
          modelId: modelMeta.id,
          provider: this.providerKey,
          modelDisplayName: modelMeta.displayName,
          status: 'RATE_LIMITED',
          errorCode: 'RATE_LIMITED',
          errorMessage: 'Groq free-tier rate limit reached. Try again shortly.',
          latencyMs: Date.now() - start,
        };
      }

      if (!res.ok) {
        return {
          modelId: modelMeta.id,
          provider: this.providerKey,
          modelDisplayName: modelMeta.displayName,
          status: 'ERROR',
          errorCode: `HTTP_${res.status}`,
          errorMessage: `Groq returned HTTP ${res.status}. Verify key and model availability.`,
          latencyMs: Date.now() - start,
        };
      }

      const data = (await res.json()) as {
        choices?: { message?: { content?: string } }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const text = data.choices?.[0]?.message?.content?.trim();

      if (!text) {
        return {
          modelId: modelMeta.id,
          provider: this.providerKey,
          modelDisplayName: modelMeta.displayName,
          status: 'ERROR',
          errorCode: 'EMPTY_RESPONSE',
          errorMessage: 'Groq returned an empty completion.',
          latencyMs: Date.now() - start,
        };
      }

      return {
        modelId: modelMeta.id,
        provider: this.providerKey,
        modelDisplayName: modelMeta.displayName,
        status: 'SUCCESS',
        text,
        inputTokens: data.usage?.prompt_tokens,
        outputTokens: data.usage?.completion_tokens,
        latencyMs: Date.now() - start,
      };
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      return {
        modelId: modelMeta.id,
        provider: this.providerKey,
        modelDisplayName: modelMeta.displayName,
        status: isAbort ? 'TIMEOUT' : 'ERROR',
        errorCode: isAbort ? 'TIMEOUT' : 'NETWORK_ERROR',
        errorMessage: isAbort
          ? `Groq request timed out after ${Math.round(request.timeoutMs / 1000)}s.`
          : 'Unable to reach Groq API.',
        latencyMs: Date.now() - start,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async generateStream(
    request: ProviderRequest,
    onDelta: (chunk: string) => void,
    signal?: AbortSignal
  ): Promise<ProviderResponse> {
    const modelMeta = GROQ_MODELS.find((m) => m.id === request.model) ?? GROQ_MODELS[0];
    const start = Date.now();
    const apiKey = process.env.GROQ_API_KEY?.trim();

    if (!apiKey) {
      return {
        modelId: modelMeta.id,
        provider: this.providerKey,
        modelDisplayName: modelMeta.displayName,
        status: 'UNCONFIGURED',
        errorCode: 'GROQ_KEY_MISSING',
        errorMessage: 'Add a free GROQ_API_KEY in server secrets (Settings > Secrets) to enable Groq models.',
        latencyMs: Date.now() - start,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs);
    const onExternalAbort = () => controller.abort();
    signal?.addEventListener('abort', onExternalAbort, { once: true });

    let fullText = '';
    try {
      const res = await fetch(GROQ_BASE_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        signal: controller.signal,
        body: JSON.stringify({
          model: modelMeta.id,
          stream: true,
          messages: [
            {
              role: 'system',
              content:
                request.systemInstruction ||
                'Provide a clear, well-structured, factual answer. Note uncertainty honestly when present.',
            },
            { role: 'user', content: request.prompt },
          ],
          temperature: 0.4,
        }),
      });

      if (!res.ok || !res.body) {
        return {
          modelId: modelMeta.id,
          provider: this.providerKey,
          modelDisplayName: modelMeta.displayName,
          status: res.status === 429 ? 'RATE_LIMITED' : 'ERROR',
          errorCode: res.status === 429 ? 'RATE_LIMITED' : `HTTP_${res.status}`,
          errorMessage:
            res.status === 429
              ? 'Groq free-tier rate limit reached. Try again shortly.'
              : `Groq returned HTTP ${res.status}.`,
          latencyMs: Date.now() - start,
        };
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (payload === '[DONE]') continue;
          try {
            const parsed = JSON.parse(payload) as {
              choices?: { delta?: { content?: string } }[];
            };
            const piece = parsed.choices?.[0]?.delta?.content;
            if (piece) {
              fullText += piece;
              onDelta(piece);
            }
          } catch {
            // Skip malformed partial SSE frames
          }
        }
      }

      return {
        modelId: modelMeta.id,
        provider: this.providerKey,
        modelDisplayName: modelMeta.displayName,
        status: fullText.trim() ? 'SUCCESS' : 'ERROR',
        text: fullText.trim() || undefined,
        errorCode: fullText.trim() ? undefined : 'EMPTY_RESPONSE',
        errorMessage: fullText.trim() ? undefined : 'Groq returned an empty stream.',
        latencyMs: Date.now() - start,
      };
    } catch (err) {
      const aborted = signal?.aborted;
      const isAbort = err instanceof Error && err.name === 'AbortError';
      return {
        modelId: modelMeta.id,
        provider: this.providerKey,
        modelDisplayName: modelMeta.displayName,
        status: aborted && fullText.trim() ? 'SUCCESS' : isAbort ? 'TIMEOUT' : 'ERROR',
        text: aborted && fullText.trim() ? fullText.trim() : undefined,
        errorCode: aborted ? 'ABORTED' : isAbort ? 'TIMEOUT' : 'NETWORK_ERROR',
        errorMessage: aborted
          ? 'Stream stopped by user.'
          : isAbort
          ? `Groq request timed out after ${Math.round(request.timeoutMs / 1000)}s.`
          : 'Unable to reach Groq API.',
        latencyMs: Date.now() - start,
      };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onExternalAbort);
    }
  }
}
