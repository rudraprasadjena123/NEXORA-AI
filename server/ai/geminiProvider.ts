import { GoogleGenAI } from '@google/genai';
import type { AIProvider, ModelInfo, ProviderHealth, ProviderRequest, ProviderResponse } from './types';

const ALL_TASKS: ModelInfo['capabilities'] = [
  'general',
  'coding',
  'education',
  'writing',
  'summarization',
  'reasoning',
];

// All listed models are free-tier eligible via @google/genai (no paid-only models).
const GEMINI_MODELS: Omit<ModelInfo, 'configured'>[] = [
  {
    id: 'gemini-3.5-flash-lite',
    provider: 'gemini',
    displayName: 'Gemini 3.5 Flash Lite',
    contextWindow: 1_000_000,
    capabilities: ALL_TASKS,
    supportsStreaming: true,
    tier: 'free-builtin',
    speedHint: 'Fastest (~2s)',
  },
  {
    id: 'gemini-helium',
    provider: 'gemini',
    displayName: 'Gemini Helium (Flash 4)',
    contextWindow: 1_000_000,
    capabilities: ALL_TASKS,
    supportsStreaming: true,
    tier: 'free-builtin',
    speedHint: 'Balanced (low thinking)',
  },
  {
    id: 'gemini-4-hydrogen',
    provider: 'gemini',
    displayName: 'Gemini 4 Hydrogen',
    contextWindow: 1_000_000,
    capabilities: ALL_TASKS,
    supportsStreaming: true,
    tier: 'free-builtin',
    speedHint: 'Standard (demand varies)',
  },
];

let cachedGeminiKey: string | null = null;
let cachedGeminiClient: GoogleGenAI | null = null;

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    cachedGeminiKey = null;
    cachedGeminiClient = null;
    return null;
  }
  if (cachedGeminiClient && cachedGeminiKey === apiKey) {
    return cachedGeminiClient;
  }
  cachedGeminiKey = apiKey;
  cachedGeminiClient = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
  return cachedGeminiClient;
}

export class GeminiProvider implements AIProvider {
  readonly providerKey = 'gemini' as const;
  readonly displayName = 'Google Gemini (Free Tier)';

  listModels(): ModelInfo[] {
    const configured = Boolean(process.env.GEMINI_API_KEY?.trim());
    return GEMINI_MODELS.map((m) => ({ ...m, configured }));
  }

  async checkAvailability(): Promise<ProviderHealth> {
    const configured = Boolean(process.env.GEMINI_API_KEY?.trim());
    return {
      provider: this.providerKey,
      displayName: this.displayName,
      status: configured ? 'HEALTHY' : 'UNCONFIGURED',
      detail: configured
        ? 'Connected via server-side Gemini API key (3 free-tier models ready).'
        : 'GEMINI_API_KEY is not configured in server environment.',
      models: this.listModels(),
    };
  }

  async generate(request: ProviderRequest): Promise<ProviderResponse> {
    const modelMeta = GEMINI_MODELS.find((m) => m.id === request.model) ?? GEMINI_MODELS[0];
    const start = Date.now();
    const client = getGeminiClient();

    if (!client) {
      return {
        modelId: modelMeta.id,
        provider: this.providerKey,
        modelDisplayName: modelMeta.displayName,
        status: 'UNCONFIGURED',
        errorCode: 'GEMINI_KEY_MISSING',
        errorMessage: 'GEMINI_API_KEY is not set in Settings > Secrets.',
        latencyMs: Date.now() - start,
      };
    }

    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      // Use low thinking on gemini-helium so multi-model comparisons finish reliably
      const generationConfig =
        modelMeta.id === 'gemini-helium'
          ? { thinking_level: 'low' as const }
          : undefined;

      const interaction = await Promise.race([
        client.interactions.create({
          model: modelMeta.id,
          input: request.prompt,
          system_instruction:
            request.systemInstruction ||
            'Provide a clear, well-structured, factual answer. When comparing items, use clean GitHub-Flavored Markdown tables with a blank line before and after and valid `| --- |` separator rows. When asked to draw a diagram, flowchart, sequence, architecture, mindmap, or timeline, ALWAYS include a valid ```mermaid fenced code block using simple quoted labels (avoid unescaped parentheses/brackets inside node text) instead of rough ASCII art. State uncertainty honestly when information is incomplete or debatable.',
          ...(generationConfig ? { generation_config: generationConfig } : {}),
          store: false,
        }),
        new Promise<never>((_, reject) => {
          timeoutId = setTimeout(() => reject(new Error('REQUEST_TIMEOUT')), request.timeoutMs);
        }),
      ]);

      const text = interaction.output_text?.trim();
      if (!text) {
        return {
          modelId: modelMeta.id,
          provider: this.providerKey,
          modelDisplayName: modelMeta.displayName,
          status: 'ERROR',
          errorCode: 'EMPTY_RESPONSE',
          errorMessage: `${modelMeta.displayName} returned an empty response for this prompt.`,
          latencyMs: Date.now() - start,
        };
      }

      return {
        modelId: modelMeta.id,
        provider: this.providerKey,
        modelDisplayName: modelMeta.displayName,
        status: 'SUCCESS',
        text,
        latencyMs: Date.now() - start,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const latencyMs = Date.now() - start;

      if (msg === 'REQUEST_TIMEOUT') {
        return {
          modelId: modelMeta.id,
          provider: this.providerKey,
          modelDisplayName: modelMeta.displayName,
          status: 'TIMEOUT',
          errorCode: 'TIMEOUT',
          errorMessage: `${modelMeta.displayName} timed out after ${Math.round(request.timeoutMs / 1000)}s. Try Gemini 3.5 Flash Lite for instant responses.`,
          latencyMs,
        };
      }

      if (msg.includes('503') || msg.includes('UNAVAILABLE') || msg.toLowerCase().includes('high demand')) {
        return {
          modelId: modelMeta.id,
          provider: this.providerKey,
          modelDisplayName: modelMeta.displayName,
          status: 'ERROR',
          errorCode: 'HIGH_DEMAND',
          errorMessage: `${modelMeta.displayName} is temporarily experiencing high demand. Retry shortly or use Gemini 3.5 Flash Lite.`,
          latencyMs,
        };
      }

      if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
        return {
          modelId: modelMeta.id,
          provider: this.providerKey,
          modelDisplayName: modelMeta.displayName,
          status: 'RATE_LIMITED',
          errorCode: 'RESOURCE_EXHAUSTED',
          errorMessage: 'Gemini free-tier rate limit reached. Wait briefly or retry.',
          latencyMs,
        };
      }

      if (msg.includes('403') || msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED')) {
        return {
          modelId: modelMeta.id,
          provider: this.providerKey,
          modelDisplayName: modelMeta.displayName,
          status: 'ERROR',
          errorCode: 'API_KEY_INVALID',
          errorMessage: 'Gemini API key was rejected. Check Settings > Secrets.',
          latencyMs,
        };
      }

      return {
        modelId: modelMeta.id,
        provider: this.providerKey,
        modelDisplayName: modelMeta.displayName,
        status: 'ERROR',
        errorCode: 'UPSTREAM_ERROR',
        errorMessage: `${modelMeta.displayName} failed to respond. Retry or select another model.`,
        latencyMs,
      };
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  }

  async generateStream(
    request: ProviderRequest,
    onDelta: (chunk: string) => void,
    signal?: AbortSignal
  ): Promise<ProviderResponse> {
    const modelMeta = GEMINI_MODELS.find((m) => m.id === request.model) ?? GEMINI_MODELS[0];
    const start = Date.now();
    const client = getGeminiClient();

    if (!client) {
      return {
        modelId: modelMeta.id,
        provider: this.providerKey,
        modelDisplayName: modelMeta.displayName,
        status: 'UNCONFIGURED',
        errorCode: 'GEMINI_KEY_MISSING',
        errorMessage: 'GEMINI_API_KEY is not set in Settings > Secrets.',
        latencyMs: Date.now() - start,
      };
    }

    let fullText = '';
    let timedOut = false;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const generationConfig =
      modelMeta.id === 'gemini-helium' ? { thinking_level: 'low' as const } : undefined;

    try {
      const streamPromise = client.interactions.create({
        model: modelMeta.id,
        input: request.prompt,
        system_instruction:
          request.systemInstruction ||
          'Provide a clear, well-structured, factual answer. When comparing items, use clean GitHub-Flavored Markdown tables with a blank line before and after and valid `| --- |` separator rows. When asked to draw a diagram, flowchart, sequence, architecture, mindmap, or timeline, ALWAYS include a valid ```mermaid fenced code block using simple quoted labels (avoid unescaped parentheses/brackets inside node text) instead of rough ASCII art. State uncertainty honestly when information is incomplete or debatable.',
        ...(generationConfig ? { generation_config: generationConfig } : {}),
        stream: true,
        store: false,
      });

      const stream = await Promise.race([
        streamPromise,
        new Promise<never>((_, reject) => {
          timeoutId = setTimeout(() => {
            timedOut = true;
            reject(new Error('REQUEST_TIMEOUT'));
          }, request.timeoutMs);
        }),
      ]);

      for await (const event of stream) {
        if (signal?.aborted) break;
        if (Date.now() - start >= request.timeoutMs) {
          timedOut = true;
          break;
        }
        if (event.event_type === 'step.delta' && event.delta.type === 'text' && event.delta.text) {
          fullText += event.delta.text;
          onDelta(event.delta.text);
        }
      }

      if (timedOut) {
        return {
          modelId: modelMeta.id,
          provider: this.providerKey,
          modelDisplayName: modelMeta.displayName,
          status: fullText.trim() ? 'SUCCESS' : 'TIMEOUT',
          text: fullText.trim() || undefined,
          errorCode: fullText.trim() ? undefined : 'TIMEOUT',
          errorMessage: fullText.trim()
            ? undefined
            : `${modelMeta.displayName} timed out after ${Math.round(request.timeoutMs / 1000)}s. Try Gemini 3.5 Flash Lite for instant responses.`,
          latencyMs: Date.now() - start,
        };
      }

      if (signal?.aborted) {
        return {
          modelId: modelMeta.id,
          provider: this.providerKey,
          modelDisplayName: modelMeta.displayName,
          status: fullText.trim() ? 'SUCCESS' : 'ERROR',
          text: fullText.trim() || undefined,
          errorCode: fullText.trim() ? undefined : 'ABORTED',
          errorMessage: fullText.trim() ? undefined : 'Stream stopped by user.',
          latencyMs: Date.now() - start,
        };
      }

      if (!fullText.trim()) {
        return {
          modelId: modelMeta.id,
          provider: this.providerKey,
          modelDisplayName: modelMeta.displayName,
          status: 'ERROR',
          errorCode: 'EMPTY_RESPONSE',
          errorMessage: `${modelMeta.displayName} returned an empty stream.`,
          latencyMs: Date.now() - start,
        };
      }

      return {
        modelId: modelMeta.id,
        provider: this.providerKey,
        modelDisplayName: modelMeta.displayName,
        status: 'SUCCESS',
        text: fullText.trim(),
        latencyMs: Date.now() - start,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const latencyMs = Date.now() - start;
      if (msg === 'REQUEST_TIMEOUT' || timedOut) {
        return {
          modelId: modelMeta.id,
          provider: this.providerKey,
          modelDisplayName: modelMeta.displayName,
          status: 'TIMEOUT',
          errorCode: 'TIMEOUT',
          errorMessage: `${modelMeta.displayName} timed out after ${Math.round(request.timeoutMs / 1000)}s. Try Gemini 3.5 Flash Lite for instant responses.`,
          latencyMs,
        };
      }
      if (msg.includes('503') || msg.toLowerCase().includes('high demand')) {
        return {
          modelId: modelMeta.id,
          provider: this.providerKey,
          modelDisplayName: modelMeta.displayName,
          status: 'ERROR',
          errorCode: 'HIGH_DEMAND',
          errorMessage: `${modelMeta.displayName} is temporarily experiencing high demand. Retry shortly or use Gemini 3.5 Flash Lite.`,
          latencyMs,
        };
      }
      if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
        return {
          modelId: modelMeta.id,
          provider: this.providerKey,
          modelDisplayName: modelMeta.displayName,
          status: 'RATE_LIMITED',
          errorCode: 'RESOURCE_EXHAUSTED',
          errorMessage: 'Gemini free-tier rate limit reached. Wait briefly or retry.',
          latencyMs,
        };
      }
      return {
        modelId: modelMeta.id,
        provider: this.providerKey,
        modelDisplayName: modelMeta.displayName,
        status: 'ERROR',
        errorCode: 'UPSTREAM_ERROR',
        errorMessage: `${modelMeta.displayName} failed to stream. Retry or select another model.`,
        latencyMs,
      };
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  }
}
