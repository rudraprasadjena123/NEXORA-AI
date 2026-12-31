import type { AIProvider, ModelInfo, ProviderHealth, ProviderRequest, ProviderResponse } from './types';

const ANTHROPIC_BASE_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';

const ALL_TASKS: ModelInfo['capabilities'] = [
  'general',
  'coding',
  'reasoning',
  'writing',
  'education',
  'summarization',
];

const ANTHROPIC_MODELS: Omit<ModelInfo, 'configured'>[] = [
  {
    id: 'claude-sonnet-5-6',
    provider: 'anthropic',
    displayName: 'Claude Sonnet 5.6',
    contextWindow: 1_000_000,
    capabilities: ALL_TASKS,
    supportsStreaming: true,
    tier: 'api-key',
    speedHint: 'Balanced coding & reasoning',
  },
  {
    id: 'claude-haiku-5-5',
    provider: 'anthropic',
    displayName: 'Claude Haiku 5.5',
    contextWindow: 1_000_000,
    capabilities: ALL_TASKS,
    supportsStreaming: true,
    tier: 'api-key',
    speedHint: 'Ultra-fast',
  },
  {
    id: 'claude-opus-5-6',
    provider: 'anthropic',
    displayName: 'Claude Opus 5.6',
    contextWindow: 1_000_000,
    capabilities: ALL_TASKS,
    supportsStreaming: true,
    tier: 'api-key',
    speedHint: 'Deep analysis',
  },
];

export class AnthropicProvider implements AIProvider {
  readonly providerKey = 'anthropic' as const;
  readonly displayName = 'Anthropic Claude';

  listModels(): ModelInfo[] {
    const configured = Boolean(process.env.ANTHROPIC_API_KEY?.trim());
    return ANTHROPIC_MODELS.map((m) => ({ ...m, configured }));
  }

  async checkAvailability(): Promise<ProviderHealth> {
    const configured = Boolean(process.env.ANTHROPIC_API_KEY?.trim());
    return {
      provider: this.providerKey,
      displayName: this.displayName,
      status: configured ? 'HEALTHY' : 'UNCONFIGURED',
      detail: configured
        ? 'Connected via server-side ANTHROPIC_API_KEY (3 Claude 5 models active).'
        : 'Set ANTHROPIC_API_KEY in Settings > Secrets to enable Claude Sonnet 5.6, Haiku 5.5, and Opus 5.6.',
      models: this.listModels(),
    };
  }

  async generate(request: ProviderRequest): Promise<ProviderResponse> {
    const modelMeta = ANTHROPIC_MODELS.find((m) => m.id === request.model) ?? ANTHROPIC_MODELS[0];
    const start = Date.now();
    const apiKey = process.env.ANTHROPIC_API_KEY?.trim();

    if (!apiKey) {
      return {
        modelId: modelMeta.id,
        provider: this.providerKey,
        modelDisplayName: modelMeta.displayName,
        status: 'UNCONFIGURED',
        errorCode: 'ANTHROPIC_KEY_MISSING',
        errorMessage: 'Add ANTHROPIC_API_KEY in server secrets (Settings > Secrets) to enable Claude models.',
        latencyMs: Date.now() - start,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs);

    try {
      const res = await fetch(ANTHROPIC_BASE_URL, {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'anthropic-version': ANTHROPIC_VERSION,
          'Content-Type': 'application/json',
        },
        signal: controller.signal,
        body: JSON.stringify({
          model: modelMeta.id,
          max_tokens: 2048,
          system:
            request.systemInstruction ||
            'Provide a clear, well-structured, factual answer. Note uncertainty honestly when present.',
          messages: [{ role: 'user', content: request.prompt }],
        }),
      });

      if (!res.ok) {
        const errInfo = await parseAnthropicError(res);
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
        content?: { type?: string; text?: string }[];
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      const text = (data.content ?? [])
        .filter((block) => block.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text!)
        .join('\n')
        .trim();

      if (!text) {
        return {
          modelId: modelMeta.id,
          provider: this.providerKey,
          modelDisplayName: modelMeta.displayName,
          status: 'ERROR',
          errorCode: 'EMPTY_RESPONSE',
          errorMessage: 'Anthropic returned an empty response.',
          latencyMs: Date.now() - start,
        };
      }

      return {
        modelId: modelMeta.id,
        provider: this.providerKey,
        modelDisplayName: modelMeta.displayName,
        status: 'SUCCESS',
        text,
        inputTokens: data.usage?.input_tokens,
        outputTokens: data.usage?.output_tokens,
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
          ? `Anthropic request timed out after ${Math.round(request.timeoutMs / 1000)}s.`
          : 'Unable to reach Anthropic API.',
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
    const modelMeta = ANTHROPIC_MODELS.find((m) => m.id === request.model) ?? ANTHROPIC_MODELS[0];
    const start = Date.now();
    const apiKey = process.env.ANTHROPIC_API_KEY?.trim();

    if (!apiKey) {
      return {
        modelId: modelMeta.id,
        provider: this.providerKey,
        modelDisplayName: modelMeta.displayName,
        status: 'UNCONFIGURED',
        errorCode: 'ANTHROPIC_KEY_MISSING',
        errorMessage: 'Add ANTHROPIC_API_KEY in server secrets (Settings > Secrets) to enable Claude models.',
        latencyMs: Date.now() - start,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs);
    const onExternalAbort = () => controller.abort();
    signal?.addEventListener('abort', onExternalAbort, { once: true });

    let fullText = '';
    let inputTokens: number | undefined;
    let outputTokens: number | undefined;

    try {
      const res = await fetch(ANTHROPIC_BASE_URL, {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'anthropic-version': ANTHROPIC_VERSION,
          'Content-Type': 'application/json',
        },
        signal: controller.signal,
        body: JSON.stringify({
          model: modelMeta.id,
          max_tokens: 2048,
          stream: true,
          system:
            request.systemInstruction ||
            'Provide a clear, well-structured, factual answer. Note uncertainty honestly when present.',
          messages: [{ role: 'user', content: request.prompt }],
        }),
      });

      if (!res.ok || !res.body) {
        const errInfo = await parseAnthropicError(res);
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
          if (!payload) continue;
          try {
            const parsed = JSON.parse(payload) as {
              type?: string;
              delta?: { type?: string; text?: string };
              message?: { usage?: { input_tokens?: number } };
              usage?: { output_tokens?: number };
            };
            if (parsed.type === 'message_start' && typeof parsed.message?.usage?.input_tokens === 'number') {
              inputTokens = parsed.message.usage.input_tokens;
            }
            if (parsed.type === 'message_delta' && typeof parsed.usage?.output_tokens === 'number') {
              outputTokens = parsed.usage.output_tokens;
            }
            if (parsed.type === 'content_block_delta' && parsed.delta?.type === 'text_delta' && parsed.delta.text) {
              fullText += parsed.delta.text;
              onDelta(parsed.delta.text);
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
        inputTokens,
        outputTokens,
        errorCode: fullText.trim() ? undefined : 'EMPTY_RESPONSE',
        errorMessage: fullText.trim() ? undefined : 'Anthropic returned an empty stream.',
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
          ? `Anthropic request timed out after ${Math.round(request.timeoutMs / 1000)}s.`
          : 'Unable to reach Anthropic API.',
        latencyMs: Date.now() - start,
      };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onExternalAbort);
    }
  }
}

async function parseAnthropicError(res: Response): Promise<{
  status: ProviderResponse['status'];
  code: string;
  message: string;
}> {
  let errType = '';
  let errMsg = '';
  try {
    const body = (await res.json()) as { error?: { type?: string; message?: string } };
    errType = String(body.error?.type || '');
    errMsg = String(body.error?.message || '').slice(0, 220);
  } catch {
    // ignore non-JSON body
  }
  const combined = `${errType} ${errMsg}`.toLowerCase();
  if (combined.includes('credit balance') || combined.includes('too low') || combined.includes('billing')) {
    return {
      status: 'ERROR',
      code: 'CREDITS_REQUIRED',
      message: 'Anthropic API key has insufficient credit balance. Add credits on console.anthropic.com or use free-tier models.',
    };
  }
  if (res.status === 429) {
    return {
      status: 'RATE_LIMITED',
      code: 'RATE_LIMITED',
      message: errMsg || 'Anthropic rate limit reached. Try again shortly.',
    };
  }
  if (res.status === 401 || res.status === 403) {
    return {
      status: 'ERROR',
      code: 'API_KEY_INVALID',
      message: 'Anthropic API key was rejected. Check ANTHROPIC_API_KEY in Settings > Secrets.',
    };
  }
  return {
    status: 'ERROR',
    code: `HTTP_${res.status}`,
    message: errMsg || `Anthropic returned HTTP ${res.status}. Verify ANTHROPIC_API_KEY and model access.`,
  };
}
