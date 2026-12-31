import type { AIProvider, ModelInfo, ProviderHealth, ProviderRequest, ProviderResponse } from './types';

const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1/chat/completions';

const ALL_TASKS: ModelInfo['capabilities'] = [
  'general',
  'coding',
  'reasoning',
  'writing',
  'education',
  'summarization',
];

const OPENROUTER_MODELS: Omit<ModelInfo, 'configured'>[] = [
  {
    id: 'openrouter/free',
    provider: 'openrouter',
    displayName: 'OpenRouter Auto (Free)',
    contextWindow: 128_000,
    capabilities: ALL_TASKS,
    supportsStreaming: true,
    tier: 'free-key',
    speedHint: 'Auto-picks live :free model',
  },
  {
    id: 'nvidia/nemotron-3-ultra-550b-a55b:free',
    provider: 'openrouter',
    displayName: 'Nemotron 3 Ultra 550B (Free)',
    contextWindow: 128_000,
    capabilities: ALL_TASKS,
    supportsStreaming: true,
    tier: 'free-key',
    speedHint: 'Large reasoning model',
  },
  {
    id: 'nvidia/nemotron-3.5-super-vl:free',
    provider: 'openrouter',
    displayName: 'Nemotron 3.5 Super (Free)',
    contextWindow: 128_000,
    capabilities: ALL_TASKS,
    supportsStreaming: true,
    tier: 'free-key',
    speedHint: 'Balanced general model',
  },
  {
    id: 'nvidia/nemotron-3.5-lightning:free',
    provider: 'openrouter',
    displayName: 'Nemotron 3.5 Lightning (Free)',
    contextWindow: 128_000,
    capabilities: ALL_TASKS,
    supportsStreaming: true,
    tier: 'free-key',
    speedHint: 'Low-latency free model',
  },
];

export class OpenRouterProvider implements AIProvider {
  readonly providerKey = 'openrouter' as const;
  readonly displayName = 'OpenRouter (:free Tier)';

  listModels(): ModelInfo[] {
    const configured = Boolean(process.env.OPENROUTER_API_KEY?.trim());
    return OPENROUTER_MODELS.map((m) => ({ ...m, configured }));
  }

  async checkAvailability(): Promise<ProviderHealth> {
    const configured = Boolean(process.env.OPENROUTER_API_KEY?.trim());
    return {
      provider: this.providerKey,
      displayName: this.displayName,
      status: configured ? 'HEALTHY' : 'UNCONFIGURED',
      detail: configured
        ? 'Connected via server-side OPENROUTER_API_KEY (4 :free tier models ready).'
        : 'Optional free key: set OPENROUTER_API_KEY in server secrets (openrouter.ai) for 4 zero-cost :free models.',
      models: this.listModels(),
    };
  }

  async generate(request: ProviderRequest): Promise<ProviderResponse> {
    const modelMeta = OPENROUTER_MODELS.find((m) => m.id === request.model) ?? OPENROUTER_MODELS[0];
    const start = Date.now();
    const apiKey = process.env.OPENROUTER_API_KEY?.trim();

    if (!apiKey) {
      return {
        modelId: modelMeta.id,
        provider: this.providerKey,
        modelDisplayName: modelMeta.displayName,
        status: 'UNCONFIGURED',
        errorCode: 'OPENROUTER_KEY_MISSING',
        errorMessage: 'Add a free OPENROUTER_API_KEY in server secrets (Settings > Secrets) to enable :free models.',
        latencyMs: Date.now() - start,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs);

    try {
      const res = await fetch(OPENROUTER_BASE_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'X-Title': 'NEXORA AI',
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
          errorMessage: 'OpenRouter free-tier rate limit reached. Try openrouter/free or retry shortly.',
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
          errorMessage: `OpenRouter returned HTTP ${res.status}. Free model capacity may be temporarily unavailable.`,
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
          errorMessage: 'OpenRouter returned an empty response.',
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
          ? `OpenRouter request timed out after ${Math.round(request.timeoutMs / 1000)}s.`
          : 'Unable to reach OpenRouter API.',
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
    const modelMeta = OPENROUTER_MODELS.find((m) => m.id === request.model) ?? OPENROUTER_MODELS[0];
    const start = Date.now();
    const apiKey = process.env.OPENROUTER_API_KEY?.trim();

    if (!apiKey) {
      return {
        modelId: modelMeta.id,
        provider: this.providerKey,
        modelDisplayName: modelMeta.displayName,
        status: 'UNCONFIGURED',
        errorCode: 'OPENROUTER_KEY_MISSING',
        errorMessage: 'Add a free OPENROUTER_API_KEY in server secrets (Settings > Secrets) to enable :free models.',
        latencyMs: Date.now() - start,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs);
    const onExternalAbort = () => controller.abort();
    signal?.addEventListener('abort', onExternalAbort, { once: true });

    let fullText = '';
    try {
      const res = await fetch(OPENROUTER_BASE_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'X-Title': 'NEXORA AI',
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
              ? 'OpenRouter free-tier rate limit reached.'
              : `OpenRouter returned HTTP ${res.status}.`,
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
        errorMessage: fullText.trim() ? undefined : 'OpenRouter returned an empty stream.',
        latencyMs: Date.now() - start,
      };
    } catch (err) {
      const aborted = signal?.aborted;
      const isAbort = err instanceof Error && err.name === 'AbortError';
      const hasPartial = Boolean(fullText.trim());
      return {
        modelId: modelMeta.id,
        provider: this.providerKey,
        modelDisplayName: modelMeta.displayName,
        status: hasPartial ? 'SUCCESS' : isAbort ? 'TIMEOUT' : 'ERROR',
        text: hasPartial ? fullText.trim() : undefined,
        errorCode: hasPartial ? undefined : aborted ? 'ABORTED' : isAbort ? 'TIMEOUT' : 'NETWORK_ERROR',
        errorMessage: hasPartial
          ? undefined
          : aborted
          ? 'Stream stopped by user.'
          : isAbort
          ? `OpenRouter free-tier model timed out after ${Math.round(request.timeoutMs / 1000)}s (upstream queue/load). Try running fewer OpenRouter models at once or use openrouter/free.`
          : 'Unable to reach OpenRouter API.',
        latencyMs: Date.now() - start,
      };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onExternalAbort);
    }
  }
}
