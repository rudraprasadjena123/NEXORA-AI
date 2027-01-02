import { GeminiProvider } from './geminiProvider';
import { GroqProvider } from './groqProvider';
import { OpenRouterProvider } from './openRouterProvider';
import { OpenAiProvider } from './openAiProvider';
import { AnthropicProvider } from './anthropicProvider';
import type {
  AIProvider,
  ModelInfo,
  ProviderHealth,
  ProviderResponse,
  TaskCategory,
} from './types';

export interface ArenaAskInput {
  prompt: string;
  taskCategory: TaskCategory;
  modelIds?: string[];
  autoRoute?: boolean;
  idempotencyKey?: string;
}

export interface ArenaAskResult {
  taskCategory: TaskCategory;
  routedModels: string[];
  responses: ProviderResponse[];
  partialFailure: boolean;
  dailyUsed: number;
  dailyLimit: number;
  deduplicated?: boolean;
}

export type ArenaStreamEvent =
  | {
      type: 'meta';
      taskCategory: TaskCategory;
      routedModels: string[];
      dailyUsed: number;
      dailyLimit: number;
    }
  | {
      type: 'model.start';
      modelId: string;
      provider: string;
      modelDisplayName: string;
    }
  | {
      type: 'model.delta';
      modelId: string;
      chunk: string;
    }
  | {
      type: 'model.done';
      response: ProviderResponse;
    }
  | {
      type: 'complete';
      result: ArenaAskResult;
    };

export interface UsageLogEntry {
  id: number;
  timestamp: string;
  provider: string;
  modelId: string;
  requestType: 'ARENA' | 'JUDGE' | 'DEBATE' | 'DOC_QA' | 'AUDIO_TTS' | 'AUDIO_TRANSCRIBE' | 'IMAGE_ANALYZE' | 'VISUAL_EXPLAIN' | 'IMAGE_GENERATE';
  outcome: ProviderResponse['status'];
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  errorCode?: string;
}

const DAILY_LIMIT = 100;
const DEFAULT_TIMEOUT_MS = 35_000;
const GEMINI_TIMEOUT_MS = 95_000;
const OPENROUTER_TIMEOUT_MS = 65_000;
const MAX_LOGS = 200;
const MAX_IDEMPOTENCY_ENTRIES = 100;
const HEALTH_CACHE_TTL_MS = 15_000;
const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_COOLDOWN_MS = 15_000;

interface CircuitState {
  consecutiveFailures: number;
  openUntil: number;
}

export class ModelRouter {
  private readonly providers: AIProvider[];
  private readonly providerByModel = new Map<string, AIProvider>();
  private readonly recentIdempotencyCache = new Map<string, { expiresAt: number; result: ArenaAskResult }>();
  private readonly usageLogs: UsageLogEntry[] = [];
  private readonly modelLatencyEma = new Map<string, number>();
  private readonly circuitByProvider = new Map<string, CircuitState>();
  private healthCache: { expiresAt: number; list: ProviderHealth[] } | null = null;
  private nextLogId = 1;
  private usageDayKey = new Date().toISOString().slice(0, 10);
  private dailyCount = 0;
  private dailyLimit = DAILY_LIMIT;

  constructor() {
    this.providers = [
      new GeminiProvider(),
      new GroqProvider(),
      new OpenRouterProvider(),
      new OpenAiProvider(),
      new AnthropicProvider(),
    ];
    for (const provider of this.providers) {
      for (const model of provider.listModels()) {
        this.providerByModel.set(model.id, provider);
      }
    }
  }

  private resetDailyIfNeeded() {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== this.usageDayKey) {
      this.usageDayKey = today;
      this.dailyCount = 0;
    }
  }

  setDailyLimit(limit: number) {
    this.dailyLimit = Math.max(1, Math.round(limit));
  }

  getDailyUsage() {
    this.resetDailyIfNeeded();
    return { used: this.dailyCount, limit: this.dailyLimit };
  }

  recordUsage(entry: Omit<UsageLogEntry, 'id' | 'timestamp'>) {
    this.usageLogs.unshift({
      ...entry,
      id: this.nextLogId++,
      timestamp: new Date().toISOString(),
    });
    if (this.usageLogs.length > MAX_LOGS) {
      this.usageLogs.length = MAX_LOGS;
    }
    this.updateReliabilityMetrics(entry);
  }

  private updateReliabilityMetrics(entry: Omit<UsageLogEntry, 'id' | 'timestamp'>) {
    const state = this.circuitByProvider.get(entry.provider) ?? {
      consecutiveFailures: 0,
      openUntil: 0,
    };

    if (entry.outcome === 'SUCCESS') {
      state.consecutiveFailures = 0;
      state.openUntil = 0;
      if (entry.latencyMs > 0) {
        const prev = this.modelLatencyEma.get(entry.modelId);
        const next = prev === undefined ? entry.latencyMs : Math.round(prev * 0.65 + entry.latencyMs * 0.35);
        this.modelLatencyEma.set(entry.modelId, next);
      }
    } else if (
      entry.outcome !== 'UNCONFIGURED' &&
      entry.errorCode !== 'ABORTED' &&
      entry.errorCode !== 'CIRCUIT_OPEN' &&
      entry.errorCode !== 'EMPTY_RESPONSE'
    ) {
      state.consecutiveFailures += 1;
      if (state.consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
        state.openUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
        this.healthCache = null;
      }
    }
    this.circuitByProvider.set(entry.provider, state);
  }

  isCircuitOpen(providerKey: string): boolean {
    const state = this.circuitByProvider.get(providerKey);
    if (!state || state.openUntil === 0) return false;
    if (Date.now() >= state.openUntil) {
      // Allow a half-open probe after cooldown expires
      state.openUntil = 0;
      state.consecutiveFailures = CIRCUIT_FAILURE_THRESHOLD - 1;
      this.circuitByProvider.set(providerKey, state);
      return false;
    }
    return true;
  }

  getCircuitCooldownSeconds(providerKey: string): number {
    const state = this.circuitByProvider.get(providerKey);
    if (!state || state.openUntil <= Date.now()) return 0;
    return Math.ceil((state.openUntil - Date.now()) / 1000);
  }

  getModelLatencyEma(modelId: string): number | undefined {
    return this.modelLatencyEma.get(modelId);
  }

  consumeQuota(count: number) {
    this.resetDailyIfNeeded();
    if (this.dailyCount + count > this.dailyLimit) {
      throw new Error('DAILY_QUOTA_EXCEEDED');
    }
    this.dailyCount += count;
  }

  getUsageSummary() {
    this.resetDailyIfNeeded();
    const byProviderMap = new Map<
      string,
      { provider: string; total: number; succeeded: number; failed: number; avgLatencyMs: number; _latSum: number }
    >();

    let totalSuccess = 0;
    let totalFailed = 0;
    let totalOutputTokens = 0;

    for (const log of this.usageLogs) {
      const bucket = byProviderMap.get(log.provider) ?? {
        provider: log.provider,
        total: 0,
        succeeded: 0,
        failed: 0,
        avgLatencyMs: 0,
        _latSum: 0,
      };
      bucket.total += 1;
      bucket._latSum += log.latencyMs;
      totalOutputTokens += log.outputTokens;
      if (log.outcome === 'SUCCESS') {
        bucket.succeeded += 1;
        totalSuccess += 1;
      } else {
        bucket.failed += 1;
        totalFailed += 1;
      }
      byProviderMap.set(log.provider, bucket);
    }

    const byProvider = Array.from(byProviderMap.values()).map(({ _latSum, ...rest }) => ({
      ...rest,
      avgLatencyMs: rest.total > 0 ? Math.round(_latSum / rest.total) : 0,
    }));

    return {
      dailyUsed: this.dailyCount,
      dailyLimit: DAILY_LIMIT,
      totalCalls: this.usageLogs.length,
      totalSuccess,
      totalFailed,
      totalOutputTokens,
      byProvider,
      recentLogs: this.usageLogs.slice(0, 30),
    };
  }

  async getProviderHealthList(forceRefresh = false): Promise<ProviderHealth[]> {
    const now = Date.now();
    if (!forceRefresh && this.healthCache && this.healthCache.expiresAt > now) {
      return this.healthCache.list.map((item) => {
        const cooldown = this.getCircuitCooldownSeconds(item.provider);
        if (cooldown > 0 && item.status === 'HEALTHY') {
          return {
            ...item,
            status: 'DEGRADED' as const,
            detail: `Temporarily paused after repeated errors (retrying in ${cooldown}s).`,
          };
        }
        return item;
      });
    }

    const fresh = await Promise.all(this.providers.map((p) => p.checkAvailability()));
    const enriched = fresh.map((item) => {
      const cooldown = this.getCircuitCooldownSeconds(item.provider);
      if (cooldown > 0 && item.status === 'HEALTHY') {
        return {
          ...item,
          status: 'DEGRADED' as const,
          detail: `Temporarily paused after repeated errors (retrying in ${cooldown}s).`,
        };
      }
      return item;
    });
    this.healthCache = { expiresAt: now + HEALTH_CACHE_TTL_MS, list: fresh };
    return enriched;
  }

  listAllModels(): ModelInfo[] {
    return this.providers.flatMap((p) => p.listModels());
  }

  selectModelsForTask(task: TaskCategory): string[] {
    const all = this.listAllModels();
    const eligible = all.filter((m) => m.capabilities.includes(task));
    const configured = eligible.filter((m) => m.configured);

    if (configured.length > 0) {
      const healthyPool = configured.filter((m) => !this.isCircuitOpen(m.provider));
      const freeHealthy = healthyPool.filter((m) => m.tier !== 'api-key');
      const pool = freeHealthy.length > 0 ? freeHealthy : healthyPool.length > 0 ? healthyPool : configured;

      // Prioritize fast, reliable free-tier models while keeping provider diversity
      const FAST_PRIORITY = new Set([
        'gemini-3.5-flash-lite',
        'openai/gpt-oss-120b',
        'qwen/qwen3.8-27b',
        'openai/gpt-oss-20b',
        'openrouter/free',
        'nvidia/nemotron-3-ultra-550b-a55b:free',
        'nvidia/nemotron-3.5-lightning:free',
      ]);
      const byProvider = new Map<string, ModelInfo[]>();
      for (const model of pool) {
        const list = byProvider.get(model.provider) ?? [];
        list.push(model);
        byProvider.set(model.provider, list);
      }
      for (const list of byProvider.values()) {
        list.sort((a, b) => {
          const prioDiff = Number(FAST_PRIORITY.has(b.id)) - Number(FAST_PRIORITY.has(a.id));
          if (prioDiff !== 0) return prioDiff;
          const latA = this.modelLatencyEma.get(a.id) ?? Number.POSITIVE_INFINITY;
          const latB = this.modelLatencyEma.get(b.id) ?? Number.POSITIVE_INFINITY;
          return latA - latB;
        });
      }
      const picked: string[] = [];
      let round = 0;
      const fastPool = pool.filter((m) => FAST_PRIORITY.has(m.id));
      while (picked.length < 3) {
        let addedAny = false;
        for (const list of byProvider.values()) {
          const candidate = list[round];
          if (
            candidate &&
            picked.length < 3 &&
            (fastPool.length < 3 || FAST_PRIORITY.has(candidate.id))
          ) {
            picked.push(candidate.id);
            addedAny = true;
          }
        }
        if (!addedAny) break;
        round += 1;
      }
      // Backfill if fewer than 3 fast models matched
      for (const model of pool) {
        if (picked.length >= 3) break;
        if (!picked.includes(model.id)) picked.push(model.id);
      }
      return picked;
    }
    return eligible.slice(0, 2).map((m) => m.id);
  }

  private getTimeoutForProvider(providerKey: AIProvider['providerKey']): number {
    if (providerKey === 'gemini') return GEMINI_TIMEOUT_MS;
    if (providerKey === 'openrouter') return OPENROUTER_TIMEOUT_MS;
    return DEFAULT_TIMEOUT_MS;
  }

  private async runWithTransientRetry(
    provider: AIProvider,
    modelId: string,
    prompt: string,
    taskCategory: TaskCategory
  ): Promise<ProviderResponse> {
    if (this.isCircuitOpen(provider.providerKey)) {
      const modelMeta = provider.listModels().find((m) => m.id === modelId);
      const cooldown = this.getCircuitCooldownSeconds(provider.providerKey);
      return {
        modelId,
        provider: provider.providerKey,
        modelDisplayName: modelMeta?.displayName ?? modelId,
        status: 'ERROR',
        errorCode: 'CIRCUIT_OPEN',
        errorMessage: `${provider.displayName} is temporarily paused after repeated errors. Retry in ${cooldown}s.`,
        latencyMs: 0,
      };
    }

    const timeoutMs = this.getTimeoutForProvider(provider.providerKey);
    const attempt = await provider.generate({
      model: modelId,
      prompt,
      taskCategory,
      timeoutMs,
    });

    // Retry ONLY once for transient rate-limit responses — never retry 4xx/key errors
    if (attempt.status === 'RATE_LIMITED') {
      await new Promise((r) => setTimeout(r, 700));
      return provider.generate({
        model: modelId,
        prompt,
        taskCategory,
        timeoutMs,
      });
    }
    return attempt;
  }

  async askArena(input: ArenaAskInput, requestType: UsageLogEntry['requestType'] = 'ARENA'): Promise<ArenaAskResult> {
    this.resetDailyIfNeeded();

    if (input.idempotencyKey) {
      const cached = this.recentIdempotencyCache.get(input.idempotencyKey);
      if (cached && cached.expiresAt > Date.now()) {
        return { ...cached.result, deduplicated: true };
      }
    }

    const requestedModels =
      input.autoRoute || !input.modelIds?.length
        ? this.selectModelsForTask(input.taskCategory)
        : input.modelIds.filter((id) => this.providerByModel.has(id)).slice(0, 4);

    if (requestedModels.length === 0) {
      throw new Error('NO_VALID_MODELS_SELECTED');
    }

    if (this.dailyCount + requestedModels.length > DAILY_LIMIT) {
      throw new Error('DAILY_QUOTA_EXCEEDED');
    }

    this.dailyCount += requestedModels.length;

    const responses = await Promise.all(
      requestedModels.map(async (modelId) => {
        const provider = this.providerByModel.get(modelId)!;
        const resp = await this.runWithTransientRetry(provider, modelId, input.prompt, input.taskCategory);
        this.recordUsage({
          provider: resp.provider,
          modelId: resp.modelId,
          requestType,
          outcome: resp.status,
          latencyMs: resp.latencyMs,
          inputTokens: resp.inputTokens ?? Math.ceil(input.prompt.length / 4),
          outputTokens: resp.outputTokens ?? (resp.text ? Math.ceil(resp.text.length / 4) : 0),
          errorCode: resp.errorCode,
        });
        return resp;
      })
    );

    const anyFailed = responses.some((r) => r.status !== 'SUCCESS');
    const result: ArenaAskResult = {
      taskCategory: input.taskCategory,
      routedModels: requestedModels,
      responses,
      partialFailure: anyFailed,
      dailyUsed: this.dailyCount,
      dailyLimit: DAILY_LIMIT,
    };

    if (input.idempotencyKey) {
      const now = Date.now();
      for (const [key, entry] of this.recentIdempotencyCache.entries()) {
        if (entry.expiresAt <= now) {
          this.recentIdempotencyCache.delete(key);
        }
      }
      while (this.recentIdempotencyCache.size >= MAX_IDEMPOTENCY_ENTRIES) {
        const oldestKey = this.recentIdempotencyCache.keys().next().value;
        if (oldestKey === undefined) break;
        this.recentIdempotencyCache.delete(oldestKey);
      }
      this.recentIdempotencyCache.set(input.idempotencyKey, {
        expiresAt: now + 60_000,
        result,
      });
    }

    return result;
  }

  async streamArena(
    input: ArenaAskInput,
    onEvent: (event: ArenaStreamEvent) => void,
    signal?: AbortSignal,
    requestType: UsageLogEntry['requestType'] = 'ARENA'
  ): Promise<ArenaAskResult> {
    this.resetDailyIfNeeded();

    const requestedModels =
      input.autoRoute || !input.modelIds?.length
        ? this.selectModelsForTask(input.taskCategory)
        : input.modelIds.filter((id) => this.providerByModel.has(id)).slice(0, 4);

    if (requestedModels.length === 0) {
      throw new Error('NO_VALID_MODELS_SELECTED');
    }

    if (this.dailyCount + requestedModels.length > DAILY_LIMIT) {
      throw new Error('DAILY_QUOTA_EXCEEDED');
    }

    this.dailyCount += requestedModels.length;

    onEvent({
      type: 'meta',
      taskCategory: input.taskCategory,
      routedModels: requestedModels,
      dailyUsed: this.dailyCount,
      dailyLimit: DAILY_LIMIT,
    });

    const responses = await Promise.all(
      requestedModels.map(async (modelId) => {
        const provider = this.providerByModel.get(modelId)!;
        const modelMeta = provider.listModels().find((m) => m.id === modelId);
        onEvent({
          type: 'model.start',
          modelId,
          provider: provider.providerKey,
          modelDisplayName: modelMeta?.displayName ?? modelId,
        });

        const timeoutMs = this.getTimeoutForProvider(provider.providerKey);
        let resp: ProviderResponse;
        if (this.isCircuitOpen(provider.providerKey)) {
          const cooldown = this.getCircuitCooldownSeconds(provider.providerKey);
          resp = {
            modelId,
            provider: provider.providerKey,
            modelDisplayName: modelMeta?.displayName ?? modelId,
            status: 'ERROR',
            errorCode: 'CIRCUIT_OPEN',
            errorMessage: `${provider.displayName} is temporarily paused after repeated errors. Retry in ${cooldown}s.`,
            latencyMs: 0,
          };
        } else if (provider.generateStream) {
          let emittedAny = false;
          resp = await provider.generateStream(
            {
              model: modelId,
              prompt: input.prompt,
              taskCategory: input.taskCategory,
              timeoutMs,
            },
            (chunk) => {
              emittedAny = true;
              if (!signal?.aborted) {
                onEvent({ type: 'model.delta', modelId, chunk });
              }
            },
            signal
          );
          if (!emittedAny && resp.status === 'RATE_LIMITED' && !signal?.aborted) {
            await new Promise((r) => setTimeout(r, 700));
            if (!signal?.aborted) {
              resp = await provider.generateStream(
                {
                  model: modelId,
                  prompt: input.prompt,
                  taskCategory: input.taskCategory,
                  timeoutMs,
                },
                (chunk) => {
                  if (!signal?.aborted) {
                    onEvent({ type: 'model.delta', modelId, chunk });
                  }
                },
                signal
              );
            }
          }
        } else {
          resp = await this.runWithTransientRetry(provider, modelId, input.prompt, input.taskCategory);
          if (resp.status === 'SUCCESS' && resp.text && !signal?.aborted) {
            onEvent({ type: 'model.delta', modelId, chunk: resp.text });
          }
        }

        this.recordUsage({
          provider: resp.provider,
          modelId: resp.modelId,
          requestType,
          outcome: resp.status,
          latencyMs: resp.latencyMs,
          inputTokens: resp.inputTokens ?? Math.ceil(input.prompt.length / 4),
          outputTokens: resp.outputTokens ?? (resp.text ? Math.ceil(resp.text.length / 4) : 0),
          errorCode: resp.errorCode,
        });

        if (!signal?.aborted) {
          onEvent({ type: 'model.done', response: resp });
        }
        return resp;
      })
    );

    const result: ArenaAskResult = {
      taskCategory: input.taskCategory,
      routedModels: requestedModels,
      responses,
      partialFailure: responses.some((r) => r.status !== 'SUCCESS'),
      dailyUsed: this.dailyCount,
      dailyLimit: DAILY_LIMIT,
    };

    if (!signal?.aborted) {
      onEvent({ type: 'complete', result });
    }
    return result;
  }

  getIdempotencyCacheSize(): number {
    return this.recentIdempotencyCache.size;
  }
}
