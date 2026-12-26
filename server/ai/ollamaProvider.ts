import type { AIProvider, ModelInfo, ProviderHealth, ProviderRequest, ProviderResponse } from './types';

function resolveOllamaBaseUrl(): string | null {
  const raw = process.env.OLLAMA_BASE_URL?.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

const ALL_TASKS: ModelInfo['capabilities'] = [
  'general',
  'coding',
  'education',
  'writing',
  'summarization',
  'reasoning',
];

const OLLAMA_MODELS: Omit<ModelInfo, 'configured'>[] = [
  {
    id: 'llama3.2:latest',
    provider: 'ollama',
    displayName: 'Llama 3.2 (Local)',
    contextWindow: 32_768,
    capabilities: ALL_TASKS,
    supportsStreaming: true,
    tier: 'local-free',
    speedHint: 'Self-hosted free',
  },
  {
    id: 'qwen2.5:7b',
    provider: 'ollama',
    displayName: 'Qwen 2.5 7B (Local)',
    contextWindow: 32_768,
    capabilities: ALL_TASKS,
    supportsStreaming: true,
    tier: 'local-free',
    speedHint: 'Strong local coding',
  },
  {
    id: 'deepseek-r1:8b',
    provider: 'ollama',
    displayName: 'DeepSeek R1 8B (Local)',
    contextWindow: 32_768,
    capabilities: ALL_TASKS,
    supportsStreaming: true,
    tier: 'local-free',
    speedHint: 'Local reasoning',
  },
  {
    id: 'mistral:latest',
    provider: 'ollama',
    displayName: 'Mistral 7B (Local)',
    contextWindow: 32_768,
    capabilities: ALL_TASKS,
    supportsStreaming: true,
    tier: 'local-free',
    speedHint: 'Self-hosted free',
  },
];

export class OllamaProvider implements AIProvider {
  readonly providerKey = 'ollama' as const;
  readonly displayName = 'Ollama Local';

  listModels(): ModelInfo[] {
    const configured = Boolean(resolveOllamaBaseUrl());
    return OLLAMA_MODELS.map((m) => ({ ...m, configured }));
  }

  async checkAvailability(): Promise<ProviderHealth> {
    const baseUrl = resolveOllamaBaseUrl();
    if (!baseUrl) {
      return {
        provider: this.providerKey,
        displayName: this.displayName,
        status: 'UNCONFIGURED',
        detail: 'Set OLLAMA_BASE_URL in Secrets to a reachable Ollama endpoint (public HTTPS tunnel for cloud hosting, or http://127.0.0.1:11434 when running locally).',
        models: this.listModels(),
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    try {
      const res = await fetch(`${baseUrl}/api/tags`, { signal: controller.signal });
      return {
        provider: this.providerKey,
        displayName: this.displayName,
        status: res.ok ? 'HEALTHY' : 'UNAVAILABLE',
        detail: res.ok ? 'Local Ollama daemon reachable.' : `Ollama returned HTTP ${res.status}.`,
        models: this.listModels(),
      };
    } catch {
      return {
        provider: this.providerKey,
        displayName: this.displayName,
        status: 'UNAVAILABLE',
        detail: 'Configured Ollama endpoint is not reachable from this server.',
        models: this.listModels(),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async generate(request: ProviderRequest): Promise<ProviderResponse> {
    const modelMeta = OLLAMA_MODELS.find((m) => m.id === request.model) ?? OLLAMA_MODELS[0];
    const start = Date.now();
    const baseUrl = resolveOllamaBaseUrl();

    if (!baseUrl) {
      return {
        modelId: modelMeta.id,
        provider: this.providerKey,
        modelDisplayName: modelMeta.displayName,
        status: 'UNCONFIGURED',
        errorCode: 'OLLAMA_NOT_CONFIGURED',
        errorMessage: 'OLLAMA_BASE_URL is not configured on the server.',
        latencyMs: Date.now() - start,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs);

    try {
      const res = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          model: modelMeta.id,
          stream: false,
          messages: [
            {
              role: 'system',
              content:
                request.systemInstruction ||
                'Provide a clear, structured, honest answer noting any uncertainty.',
            },
            { role: 'user', content: request.prompt },
          ],
        }),
      });

      if (!res.ok) {
        return {
          modelId: modelMeta.id,
          provider: this.providerKey,
          modelDisplayName: modelMeta.displayName,
          status: 'ERROR',
          errorCode: `HTTP_${res.status}`,
          errorMessage: `Ollama returned HTTP ${res.status}.`,
          latencyMs: Date.now() - start,
        };
      }

      const data = (await res.json()) as {
        message?: { content?: string };
        prompt_eval_count?: number;
        eval_count?: number;
      };
      const text = data.message?.content?.trim();
      if (!text) {
        return {
          modelId: modelMeta.id,
          provider: this.providerKey,
          modelDisplayName: modelMeta.displayName,
          status: 'ERROR',
          errorCode: 'EMPTY_RESPONSE',
          errorMessage: 'Ollama returned an empty response.',
          latencyMs: Date.now() - start,
        };
      }

      return {
        modelId: modelMeta.id,
        provider: this.providerKey,
        modelDisplayName: modelMeta.displayName,
        status: 'SUCCESS',
        text,
        inputTokens: data.prompt_eval_count,
        outputTokens: data.eval_count,
        latencyMs: Date.now() - start,
      };
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      return {
        modelId: modelMeta.id,
        provider: this.providerKey,
        modelDisplayName: modelMeta.displayName,
        status: isAbort ? 'TIMEOUT' : 'ERROR',
        errorCode: isAbort ? 'TIMEOUT' : 'OLLAMA_UNREACHABLE',
        errorMessage: isAbort
          ? `Ollama timed out after ${Math.round(request.timeoutMs / 1000)}s.`
          : 'Could not reach the configured local Ollama daemon.',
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
    const modelMeta = OLLAMA_MODELS.find((m) => m.id === request.model) ?? OLLAMA_MODELS[0];
    const start = Date.now();
    const baseUrl = resolveOllamaBaseUrl();

    if (!baseUrl) {
      return {
        modelId: modelMeta.id,
        provider: this.providerKey,
        modelDisplayName: modelMeta.displayName,
        status: 'UNCONFIGURED',
        errorCode: 'OLLAMA_NOT_CONFIGURED',
        errorMessage: 'OLLAMA_BASE_URL is not configured on the server.',
        latencyMs: Date.now() - start,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs);
    const onExternalAbort = () => controller.abort();
    signal?.addEventListener('abort', onExternalAbort, { once: true });

    let assembled = '';
    let inputTokens: number | undefined;
    let outputTokens: number | undefined;

    try {
      const res = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          model: modelMeta.id,
          stream: true,
          messages: [
            {
              role: 'system',
              content:
                request.systemInstruction ||
                'Provide a clear, structured, honest answer noting any uncertainty.',
            },
            { role: 'user', content: request.prompt },
          ],
        }),
      });

      if (!res.ok || !res.body) {
        return {
          modelId: modelMeta.id,
          provider: this.providerKey,
          modelDisplayName: modelMeta.displayName,
          status: 'ERROR',
          errorCode: `HTTP_${res.status}`,
          errorMessage: `Ollama returned HTTP ${res.status}.`,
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
          if (!line) continue;
          try {
            const parsed = JSON.parse(line) as {
              message?: { content?: string };
              done?: boolean;
              prompt_eval_count?: number;
              eval_count?: number;
            };
            const piece = parsed.message?.content;
            if (piece) {
              assembled += piece;
              onDelta(piece);
            }
            if (parsed.done) {
              inputTokens = parsed.prompt_eval_count;
              outputTokens = parsed.eval_count;
            }
          } catch {
            // Skip malformed NDJSON fragment
          }
        }
      }

      const finalText = assembled.trim();
      if (!finalText) {
        return {
          modelId: modelMeta.id,
          provider: this.providerKey,
          modelDisplayName: modelMeta.displayName,
          status: 'ERROR',
          errorCode: 'EMPTY_RESPONSE',
          errorMessage: 'Ollama returned an empty response.',
          latencyMs: Date.now() - start,
        };
      }

      return {
        modelId: modelMeta.id,
        provider: this.providerKey,
        modelDisplayName: modelMeta.displayName,
        status: 'SUCCESS',
        text: finalText,
        inputTokens,
        outputTokens,
        latencyMs: Date.now() - start,
      };
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      if (isAbort && assembled.trim().length > 0 && signal?.aborted) {
        return {
          modelId: modelMeta.id,
          provider: this.providerKey,
          modelDisplayName: modelMeta.displayName,
          status: 'SUCCESS',
          text: assembled.trim(),
          latencyMs: Date.now() - start,
        };
      }
      return {
        modelId: modelMeta.id,
        provider: this.providerKey,
        modelDisplayName: modelMeta.displayName,
        status: isAbort ? 'TIMEOUT' : 'ERROR',
        errorCode: isAbort ? (signal?.aborted ? 'ABORTED' : 'TIMEOUT') : 'OLLAMA_UNREACHABLE',
        errorMessage: isAbort
          ? signal?.aborted
            ? 'Streaming stopped by user.'
            : `Ollama timed out after ${Math.round(request.timeoutMs / 1000)}s.`
          : 'Could not reach the configured local Ollama daemon.',
        latencyMs: Date.now() - start,
      };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onExternalAbort);
    }
  }
}
