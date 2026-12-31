import type { AIProvider, ModelInfo, ProviderHealth, ProviderRequest, ProviderResponse } from './types';

const OPENAI_BASE_URL = 'https://api.openai.com/v1/chat/completions';

const ALL_TASKS: ModelInfo['capabilities'] = [
  'general',
  'coding',
  'reasoning',
  'writing',
  'education',
  'summarization',
];

const OPENAI_MODELS: Omit<ModelInfo, 'configured'>[] = [
  {
    id: 'gpt-6.2-sol',
    provider: 'openai',
    displayName: 'GPT-6.2 Sol (OpenAI)',
    contextWindow: 1_000_000,
    capabilities: ALL_TASKS,
    supportsStreaming: true,
    tier: 'api-key',
    speedHint: 'Balanced flagship',
  },
  {
    id: 'gpt-6.1-terra',
    provider: 'openai',
    displayName: 'GPT-6.1 Terra (OpenAI)',
    contextWindow: 1_000_000,
    capabilities: ALL_TASKS,
    supportsStreaming: true,
    tier: 'api-key',
    speedHint: 'Fast multimodal',
  },
  {
    id: 'gpt-6-luna',
    provider: 'openai',
    displayName: 'GPT-6 Luna (OpenAI)',
    contextWindow: 1_000_000,
    capabilities: ALL_TASKS,
    supportsStreaming: true,
    tier: 'api-key',
    speedHint: 'High-efficiency fast',
  },
];

export class OpenAiProvider implements AIProvider {
  readonly providerKey = 'openai' as const;
  readonly displayName = 'OpenAI';

  listModels(): ModelInfo[] {
    const configured = Boolean(process.env.OPENAI_API_KEY?.trim());
    return OPENAI_MODELS.map((m) => ({ ...m, configured }));
  }

  async checkAvailability(): Promise<ProviderHealth> {
    const configured = Boolean(process.env.OPENAI_API_KEY?.trim());
    return {
      provider: this.providerKey,
      displayName: this.displayName,
      status: configured ? 'HEALTHY' : 'UNCONFIGURED',
      detail: configured
        ? 'Connected via server-side OPENAI_API_KEY (3 GPT-6 models active).'
        : 'Set OPENAI_API_KEY in Settings > Secrets to enable GPT-6.2 Sol, GPT-6.1 Terra, and GPT-6 Luna.',
      models: this.listModels(),
    };
  }

  async generate(request: ProviderRequest): Promise<ProviderResponse> {
    const modelMeta = OPENAI_MODELS.find((m) => m.id === request.model) ?? OPENAI_MODELS[0];
    const start = Date.now();
    const apiKey = process.env.OPENAI_API_KEY?.trim();

    if (!apiKey) {
      return {
        modelId: modelMeta.id,
        provider: this.providerKey,
        modelDisplayName: modelMeta.displayName,
        status: 'UNCONFIGURED',
        errorCode: 'OPENAI_KEY_MISSING',
        errorMessage: 'Add OPENAI_API_KEY in server secrets (Settings > Secrets) to enable OpenAI models.',
        latencyMs: Date.now() - start,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs);

    try {
      const res = await fetch(OPENAI_BASE_URL, {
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
        }),
      });

      if (!res.ok) {
        const errInfo = await parseOpenAiError(res);
        return {
          modelId: modelMeta.id,
          provider: this.providerKey,
          modelDisplayName: modelMeta.displayName,
          status: errInfo.status,
          errorCode: errInfo.code,
          errorMessage: errInfo.message,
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
          errorMessage: 'OpenAI returned an empty completion.',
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
          ? `OpenAI request timed out after ${Math.round(request.timeoutMs / 1000)}s.`
          : 'Unable to reach OpenAI API.',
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
    const modelMeta = OPENAI_MODELS.find((m) => m.id === request.model) ?? OPENAI_MODELS[0];
    const start = Date.now();
    const apiKey = process.env.OPENAI_API_KEY?.trim();

    if (!apiKey) {
      return {
        modelId: modelMeta.id,
        provider: this.providerKey,
        modelDisplayName: modelMeta.displayName,
        status: 'UNCONFIGURED',
        errorCode: 'OPENAI_KEY_MISSING',
        errorMessage: 'Add OPENAI_API_KEY in server secrets (Settings > Secrets) to enable OpenAI models.',
        latencyMs: Date.now() - start,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs);
    const onExternalAbort = () => controller.abort();
    signal?.addEventListener('abort', onExternalAbort, { once: true });

    let fullText = '';
    try {
      const res = await fetch(OPENAI_BASE_URL, {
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
        }),
      });

      if (!res.ok || !res.body) {
        const errInfo = await parseOpenAiError(res);
        return {
          modelId: modelMeta.id,
          provider: this.providerKey,
          modelDisplayName: modelMeta.displayName,
          status: errInfo.status,
          errorCode: errInfo.code,
          errorMessage: errInfo.message,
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
            // Skip malformed partial SSE frame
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
        errorMessage: fullText.trim() ? undefined : 'OpenAI returned an empty stream.',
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
          ? `OpenAI request timed out after ${Math.round(request.timeoutMs / 1000)}s.`
          : 'Unable to reach OpenAI API.',
        latencyMs: Date.now() - start,
      };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onExternalAbort);
    }
  }
}

async function parseOpenAiError(res: Response): Promise<{
  status: ProviderResponse['status'];
  code: string;
  message: string;
}> {
  let errCode = '';
  let errMsg = '';
  try {
    const body = (await res.json()) as { error?: { code?: string; type?: string; message?: string } };
    errCode = String(body.error?.code || body.error?.type || '');
    errMsg = String(body.error?.message || '').slice(0, 220);
  } catch {
    // ignore non-JSON body
  }
  const combined = `${errCode} ${errMsg}`.toLowerCase();
  if (combined.includes('insufficient_quota') || combined.includes('billing') || combined.includes('exceeded your current quota')) {
    return {
      status: 'ERROR',
      code: 'INSUFFICIENT_QUOTA',
      message: 'OpenAI API key has no available quota or billing credits. Add billing credits on platform.openai.com or use free-tier models.',
    };
  }
  if (res.status === 429) {
    return {
      status: 'RATE_LIMITED',
      code: 'RATE_LIMITED',
      message: errMsg || 'OpenAI rate limit reached. Try again shortly.',
    };
  }
  if (res.status === 401) {
    return {
      status: 'ERROR',
      code: 'API_KEY_INVALID',
      message: 'OpenAI API key was rejected. Check OPENAI_API_KEY in Settings > Secrets.',
    };
  }
  return {
    status: 'ERROR',
    code: errCode ? errCode.toUpperCase().slice(0, 40) : `HTTP_${res.status}`,
    message: errMsg || `OpenAI returned HTTP ${res.status}. Verify OPENAI_API_KEY and model access.`,
  };
}
