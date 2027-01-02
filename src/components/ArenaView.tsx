import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Scale,
  Search,
  Send,
  Square,
  Wand2,
  X,
  XCircle,
} from 'lucide-react';
import { apiFetch, extractApiErrorMessage, isRemoteBackendConfigured } from '../lib/apiClient';
import { nexoraApi, type ReferenceImageHit, type ResearchHitDto } from '../lib/nexoraApi';
import { FormattedResponse } from './FormattedResponse';
import { getPlanDefinition, type PlanTier } from '../lib/plans';
import type { MediaUsageState } from './UpgradeModal';

type TaskCategory =
  | 'general'
  | 'coding'
  | 'education'
  | 'writing'
  | 'summarization'
  | 'reasoning';

interface ModelInfo {
  id: string;
  provider: string;
  displayName: string;
  contextWindow: number;
  capabilities: TaskCategory[];
  supportsStreaming: boolean;
  configured: boolean;
  tier?: 'free-builtin' | 'free-key' | 'local-free' | 'api-key';
  speedHint?: string;
}

interface ProviderHealth {
  provider: string;
  displayName: string;
  status: 'HEALTHY' | 'UNCONFIGURED' | 'UNAVAILABLE' | 'DEGRADED';
  detail: string;
  models: ModelInfo[];
}

export interface ProviderResponse {
  modelId: string;
  provider: string;
  modelDisplayName: string;
  status: 'SUCCESS' | 'PARTIAL' | 'CANCELLED' | 'TIMEOUT' | 'RATE_LIMITED' | 'UNCONFIGURED' | 'ERROR';
  text?: string;
  errorCode?: string;
  errorMessage?: string;
  latencyMs: number;
  inputTokens?: number;
  outputTokens?: number;
}

interface ArenaAskResult {
  taskCategory: TaskCategory;
  routedModels: string[];
  responses: ProviderResponse[];
  partialFailure: boolean;
  dailyUsed: number;
  dailyLimit: number;
  conversationId?: string;
  messageId?: string;
}

interface ArenaViewProps {
  defaultTaskCategory?: TaskCategory;
  userId?: string | null;
  planTier?: PlanTier;
  onOpenUpgrade?: () => void;
  onMediaUsageUpdate?: (next: MediaUsageState) => void;
  onOpenImageStudio?: () => void;
  onResultReady?: (
    question: string,
    responses: ProviderResponse[],
    meta?: { conversationId?: string; messageId?: string; dailyUsed?: number; dailyLimit?: number }
  ) => void;
  onOpenComparison?: () => void;
}

const TASKS: { value: TaskCategory; label: string }[] = [
  { value: 'general', label: 'General' },
  { value: 'coding', label: 'Coding' },
  { value: 'reasoning', label: 'Reasoning' },
  { value: 'education', label: 'Education' },
  { value: 'writing', label: 'Writing' },
  { value: 'summarization', label: 'Summarization' },
];

const STARTER_PROMPTS: { label: string; task: TaskCategory; prompt: string }[] = [
  {
    label: 'SQL vs NoSQL',
    task: 'coding',
    prompt: 'Compare PostgreSQL vs Firestore for a multi-tenant SaaS app with real-time chat and analytics.',
  },
  {
    label: 'Explain Recursion',
    task: 'education',
    prompt: 'Explain recursion vs iteration using a clear real-world analogy and a short code example.',
  },
  {
    label: 'Product Strategy',
    task: 'reasoning',
    prompt: 'Give 3 concrete pros and cons of launching a freemium AI tool before adding paid plans.',
  },
];

type StreamEvent =
  | {
      type: 'meta';
      taskCategory: TaskCategory;
      routedModels: string[];
      dailyUsed: number;
      dailyLimit: number;
      conversationId?: string;
      messageId?: string;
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
      type: 'model.error';
      modelId: string;
      provider: string;
      errorCode?: string;
      errorMessage?: string;
      partialText?: string;
    }
  | {
      type: 'complete';
      result: ArenaAskResult;
    }
  | {
      type: 'error';
      status?: number;
      error: string;
    };

export function ArenaView({
  defaultTaskCategory = 'general',
  userId,
  planTier = 'FREE',
  onOpenUpgrade,
  onMediaUsageUpdate,
  onOpenImageStudio,
  onResultReady,
  onOpenComparison,
}: ArenaViewProps) {
  const [providers, setProviders] = useState<ProviderHealth[]>([]);
  const [loadingProviders, setLoadingProviders] = useState(true);
  const [providerError, setProviderError] = useState<string | null>(null);
  const [usage, setUsage] = useState<{ used: number; limit: number }>({
    used: 0,
    limit: getPlanDefinition(planTier).dailyRequestsLimit,
  });

  const [prompt, setPrompt] = useState('');
  const [lastPrompt, setLastPrompt] = useState('');
  const [taskCategory, setTaskCategory] = useState<TaskCategory>(defaultTaskCategory);
  const [autoRoute, setAutoRoute] = useState(true);
  const [selectedModels, setSelectedModels] = useState<string[]>(
    planTier === 'PRO'
      ? ['gemini-3.5-flash-lite', 'openai/gpt-oss-120b', 'openai/gpt-oss-20b']
      : ['gemini-3.5-flash-lite', 'openai/gpt-oss-120b']
  );

  const [submitting, setSubmitting] = useState(false);
  const [streamingModels, setStreamingModels] = useState<Record<string, boolean>>({});
  const [regeneratingModel, setRegeneratingModel] = useState<string | null>(null);
  const [askError, setAskError] = useState<string | null>(null);
  const [result, setResult] = useState<ArenaAskResult | null>(null);
  const [mobileTabIdx, setMobileTabIdx] = useState(0);
  const [copiedModel, setCopiedModel] = useState<string | null>(null);
  const [retryingFailed, setRetryingFailed] = useState(false);
  const [ttftMs, setTtftMs] = useState<Record<string, number>>({});
  const [researchQuery, setResearchQuery] = useState('');
  const [researchLoading, setResearchLoading] = useState(false);
  const [researchError, setResearchError] = useState<string | null>(null);
  const [researchHits, setResearchHits] = useState<ResearchHitDto[]>([]);
  const [researchProvider, setResearchProvider] = useState<string | null>(null);
  const [researchSavedSources, setResearchSavedSources] = useState<
    { id?: string; sourceTitle?: string; sourceUrl?: string; searchProvider?: string }[]
  >([]);
  const streamAbortRef = useRef<AbortController | null>(null);
  const rafRef = useRef<number | null>(null);
  const remoteMode = isRemoteBackendConfigured();

  // Inline free image generation & photo search inside Arena (ChatGPT-style)
  const [inlineImgLoading, setInlineImgLoading] = useState<'generate' | 'search' | null>(null);
  const [inlineImgError, setInlineImgError] = useState<string | null>(null);
  const [inlineGenImage, setInlineGenImage] = useState<{
    dataUrl: string;
    mimeType: string;
    providerUsed: 'pollinations' | 'ai-horde';
    width: number;
    height: number;
    prompt: string;
    seed: number;
  } | null>(null);
  const [inlinePhotoHits, setInlinePhotoHits] = useState<ReferenceImageHit[]>([]);
  const [inlinePhotoQuery, setInlinePhotoQuery] = useState<string | null>(null);

  const looksLikeImageRequest =
    /\b(generate|create|draw|make|fetch|show|find|paint|sketch|render|give)\b.*\b(image|picture|photo|logo|illustration|poster|wallpaper|drawing|diagram|chart)\b/i.test(
      prompt
    );

  const handleInlineGenerateImage = async (overridePrompt?: string) => {
    const clean = (overridePrompt ?? prompt).trim();
    if (!clean) {
      setInlineImgError('Type what image you want in the prompt box first.');
      return;
    }
    setInlineImgError(null);
    setInlineImgLoading('generate');
    try {
      const res = await nexoraApi.generateFreeImage({
        prompt: clean.slice(0, 600),
        style: 'digital-art',
        aspectRatio: '1:1',
      });
      setInlineGenImage({
        dataUrl: `data:${res.mimeType};base64,${res.imageBase64}`,
        mimeType: res.mimeType,
        providerUsed: res.providerUsed,
        width: res.width,
        height: res.height,
        prompt: clean,
        seed: res.seed,
      });
      if (res.mediaUsage && onMediaUsageUpdate) {
        onMediaUsageUpdate(res.mediaUsage);
      }
    } catch (err) {
      setInlineImgError(
        err instanceof Error
          ? err.message
          : 'Free AI image generators are busy. Try Fetch Photos instead.'
      );
    } finally {
      setInlineImgLoading(null);
    }
  };

  const handleInlineSearchPhotos = async (overridePrompt?: string) => {
    const raw = (overridePrompt ?? prompt).trim();
    if (!raw) {
      setInlineImgError('Type a topic in the prompt box to fetch real photos.');
      return;
    }
    const clean = raw
      .replace(/^(please\s+)?(show|fetch|find|search|give|get)\s+(me\s+)?(a\s+|an\s+|some\s+)?(image|picture|photo|diagram|illustration)s?\s+(of\s+)?/i, '')
      .trim()
      .slice(0, 120) || raw.slice(0, 120);
    setInlineImgError(null);
    setInlineImgLoading('search');
    setInlinePhotoQuery(clean);
    try {
      const res = await nexoraApi.searchReferenceImages({ query: clean, limit: 4 });
      setInlinePhotoHits(res.hits ?? []);
      if (!res.hits || res.hits.length === 0) {
        setInlineImgError(`No Wikipedia/Wikimedia photos found for "${clean}". Try Generate Image instead.`);
      }
    } catch (err) {
      setInlineImgError(
        err instanceof Error ? err.message : 'Unable to fetch reference images right now.'
      );
    } finally {
      setInlineImgLoading(null);
    }
  };

  useEffect(() => {
    setTaskCategory(defaultTaskCategory);
  }, [defaultTaskCategory]);

  useEffect(() => {
    const planDef = getPlanDefinition(planTier);
    setSelectedModels((prev) =>
      prev.length > planDef.maxArenaModels ? prev.slice(0, planDef.maxArenaModels) : prev
    );
    setUsage((prev) => ({ ...prev, limit: planDef.dailyRequestsLimit }));
  }, [planTier]);

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort();
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const safeReadJson = async (res: Response): Promise<{ ok: boolean; data: Record<string, unknown> | null }> => {
    const text = await res.text();
    if (!text) return { ok: false, data: null };
    try {
      return { ok: true, data: JSON.parse(text) as Record<string, unknown> };
    } catch {
      return { ok: false, data: null };
    }
  };

  const loadProviders = async (forceRefresh = false, attempt = 0): Promise<void> => {
    setLoadingProviders(true);
    if (attempt === 0) setProviderError(null);
    try {
      const res = await apiFetch(forceRefresh ? '/api/v1/providers?refresh=true' : '/api/v1/providers');
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const parsed = await safeReadJson(res);
      if (!parsed.ok || !parsed.data || !Array.isArray(parsed.data.providers)) {
        throw new Error('Invalid JSON response from server');
      }
      const data = parsed.data as unknown as {
        providers: ProviderHealth[];
        usage: { used: number; limit: number };
      };
      setProviders(data.providers);
      if (data.usage) setUsage(data.usage);
      setProviderError(null);
      const liveFree = data.providers
        .flatMap((p) => p.models)
        .filter((m) => m.configured && m.tier !== 'api-key')
        .map((m) => m.id);
      const liveConfigured = data.providers
        .flatMap((p) => p.models)
        .filter((m) => m.configured)
        .map((m) => m.id);
      const defaultPool = liveFree.length > 0 ? liveFree : liveConfigured;
      if (defaultPool.length > 0) {
        setSelectedModels((prev) => {
          const validPrev = prev.filter((id) => defaultPool.includes(id));
          return validPrev.length >= 2 ? validPrev : defaultPool.slice(0, 3);
        });
      }
    } catch (err) {
      if (attempt < 2) {
        const delayMs = attempt === 0 ? 600 : 1500;
        await new Promise((r) => setTimeout(r, delayMs));
        return loadProviders(forceRefresh, attempt + 1);
      }
      const reason = err instanceof Error && err.message ? err.message : 'network error';
      setProviderError(`Unable to reach backend /api/v1/providers (${reason}). Click Refresh to retry.`);
    } finally {
      setLoadingProviders(false);
    }
  };

  useEffect(() => {
    void loadProviders();
  }, []);

  const allModels = providers.flatMap((p) => p.models);
  const activeModels = allModels.filter((m) => m.configured && m.tier !== 'api-key');
  const optionalModels = allModels.filter((m) => !m.configured || m.tier === 'api-key');

  const MAX_MANUAL_MODELS = getPlanDefinition(planTier).maxArenaModels;

  const toggleModel = (id: string) => {
    setAutoRoute(false);
    if (selectedModels.includes(id)) {
      setAskError(null);
      setSelectedModels((prev) => prev.filter((m) => m !== id));
      return;
    }
    if (selectedModels.length >= MAX_MANUAL_MODELS) {
      if (planTier === 'FREE') {
        setAskError('Free plan compares up to 2 models at once. Upgrade to Pro (₹20/month) to compare up to 4 models.');
        onOpenUpgrade?.();
      } else {
        setAskError(`You can compare up to ${MAX_MANUAL_MODELS} models at once. Deselect one to pick another.`);
      }
      return;
    }
    setAskError(null);
    setSelectedModels((prev) => [...prev, id]);
  };

  const handleStopStream = () => {
    streamAbortRef.current?.abort();
  };

  const runNonStreamingFallback = async (trimmed: string) => {
    const res = await apiFetch('/api/v1/arena/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: trimmed,
        taskCategory,
        autoRoute,
        modelIds: autoRoute ? undefined : selectedModels,
        idempotencyKey: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      }),
    });
    const parsed = await safeReadJson(res);
    if (!res.ok) {
      setAskError(extractApiErrorMessage(parsed.data, `Arena request failed (HTTP ${res.status}).`));
      return;
    }
    if (!parsed.ok || !parsed.data || !Array.isArray(parsed.data.responses)) {
      setAskError('Received an unexpected response from the backend. Please retry.');
      return;
    }
    const typed = parsed.data as unknown as ArenaAskResult;
    setResult(typed);
    setUsage({ used: typed.dailyUsed, limit: typed.dailyLimit });
    onResultReady?.(trimmed, typed.responses, {
      conversationId: typed.conversationId,
      messageId: typed.messageId,
      dailyUsed: typed.dailyUsed,
      dailyLimit: typed.dailyLimit,
    });
  };

  const handleAsk = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = prompt.trim();
    if (!trimmed) {
      setAskError('Enter a question to compare across models.');
      return;
    }
    if (!autoRoute && selectedModels.length === 0) {
      setAskError('Select at least one model or enable Smart Router.');
      return;
    }

    streamAbortRef.current?.abort();
    const controller = new AbortController();
    streamAbortRef.current = controller;

    setAskError(null);
    setSubmitting(true);
    setStreamingModels({});
    setTtftMs({});
    setLastPrompt(trimmed);
    setMobileTabIdx(0);

    const requestStartMs = performance.now();
    const firstTokenRecorded = new Set<string>();
    let receivedAnyEvent = false;
    const finishedModels = new Set<string>();
    let workingResponses: ProviderResponse[] = [];
    let currentMeta: {
      taskCategory: TaskCategory;
      routedModels: string[];
      dailyUsed: number;
      dailyLimit: number;
      conversationId?: string;
      messageId?: string;
    } = {
      taskCategory,
      routedModels: [],
      dailyUsed: usage.used,
      dailyLimit: usage.limit,
    };

    const flushWorkingResult = () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      setResult({
        taskCategory: currentMeta.taskCategory,
        routedModels: currentMeta.routedModels,
        responses: [...workingResponses],
        partialFailure: workingResponses.some((r) => r.status !== 'SUCCESS'),
        dailyUsed: currentMeta.dailyUsed,
        dailyLimit: currentMeta.dailyLimit,
      });
    };

    const scheduleWorkingResult = () => {
      if (rafRef.current !== null) return;
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        setResult({
          taskCategory: currentMeta.taskCategory,
          routedModels: currentMeta.routedModels,
          responses: [...workingResponses],
          partialFailure: workingResponses.some((r) => r.status !== 'SUCCESS'),
          dailyUsed: currentMeta.dailyUsed,
          dailyLimit: currentMeta.dailyLimit,
        });
      });
    };

    try {
      const res = await apiFetch('/api/v1/arena/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          prompt: trimmed,
          taskCategory,
          autoRoute,
          modelIds: autoRoute ? undefined : selectedModels,
          idempotencyKey: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        }),
      });

      const contentType = res.headers.get('content-type') || '';
      if (!res.ok || !res.body || !contentType.includes('text/event-stream')) {
        if (!res.ok && res.status >= 400 && res.status < 500) {
          const errBody = await res.json().catch(() => null);
          const fallback =
            res.status === 401
              ? 'Authentication required. Please sign in and retry.'
              : res.status === 403
              ? 'You do not have permission to run this Arena request.'
              : res.status === 429
              ? 'Rate limit or daily quota reached.'
              : `Arena request failed (HTTP ${res.status}).`;
          setAskError(extractApiErrorMessage(errBody, fallback));
          return;
        }
        await runNonStreamingFallback(trimmed);
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';

        for (const frame of frames) {
          const dataLines = frame
            .split('\n')
            .map((l) => l.trim())
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5).trim());
          if (dataLines.length === 0) continue;

          let evt: StreamEvent;
          try {
            evt = JSON.parse(dataLines.join('')) as StreamEvent;
          } catch {
            continue;
          }
          receivedAnyEvent = true;

          if (evt.type === 'error') {
            setAskError(evt.error || 'Streaming failed.');
            continue;
          }

          if (evt.type === 'meta') {
            currentMeta = {
              taskCategory: evt.taskCategory,
              routedModels: evt.routedModels,
              dailyUsed: evt.dailyUsed,
              dailyLimit: evt.dailyLimit,
              conversationId: evt.conversationId,
              messageId: evt.messageId,
            };
            setUsage({ used: evt.dailyUsed, limit: evt.dailyLimit });
            flushWorkingResult();
          } else if (evt.type === 'model.start') {
            const exists = workingResponses.some((r) => r.modelId === evt.modelId);
            if (!exists) {
              workingResponses = [
                ...workingResponses,
                {
                  modelId: evt.modelId,
                  provider: evt.provider,
                  modelDisplayName: evt.modelDisplayName,
                  status: 'SUCCESS',
                  text: '',
                  latencyMs: 0,
                },
              ];
            }
            setStreamingModels((prev) => ({ ...prev, [evt.modelId]: true }));
            flushWorkingResult();
          } else if (evt.type === 'model.delta') {
            if (!firstTokenRecorded.has(evt.modelId)) {
              firstTokenRecorded.add(evt.modelId);
              const elapsed = Math.max(1, Math.round(performance.now() - requestStartMs));
              setTtftMs((prev) => ({ ...prev, [evt.modelId]: elapsed }));
            }
            workingResponses = workingResponses.map((r) =>
              r.modelId === evt.modelId ? { ...r, text: `${r.text ?? ''}${evt.chunk}` } : r
            );
            scheduleWorkingResult();
          } else if (evt.type === 'model.done') {
            finishedModels.add(evt.response.modelId);
            const idx = workingResponses.findIndex((r) => r.modelId === evt.response.modelId);
            if (idx >= 0) {
              workingResponses = workingResponses.map((r) =>
                r.modelId === evt.response.modelId ? evt.response : r
              );
            } else {
              workingResponses = [...workingResponses, evt.response];
            }
            setStreamingModels((prev) => {
              const next = { ...prev };
              delete next[evt.response.modelId];
              return next;
            });
            flushWorkingResult();
          } else if (evt.type === 'model.error') {
            finishedModels.add(evt.modelId);
            const hasPartial = Boolean(evt.partialText && evt.partialText.length > 0);
            const errorResp: ProviderResponse = {
              modelId: evt.modelId,
              provider: evt.provider,
              modelDisplayName:
                workingResponses.find((r) => r.modelId === evt.modelId)?.modelDisplayName ?? evt.modelId,
              status: hasPartial ? 'PARTIAL' : 'ERROR',
              text: evt.partialText ?? workingResponses.find((r) => r.modelId === evt.modelId)?.text,
              errorCode: evt.errorCode,
              errorMessage: evt.errorMessage || 'Streaming error from provider.',
              latencyMs: Math.max(0, Math.round(performance.now() - requestStartMs)),
            };
            const idx = workingResponses.findIndex((r) => r.modelId === evt.modelId);
            workingResponses =
              idx >= 0
                ? workingResponses.map((r) => (r.modelId === evt.modelId ? errorResp : r))
                : [...workingResponses, errorResp];
            setStreamingModels((prev) => {
              const next = { ...prev };
              delete next[evt.modelId];
              return next;
            });
            flushWorkingResult();
          } else if (evt.type === 'complete') {
            if (rafRef.current !== null) {
              cancelAnimationFrame(rafRef.current);
              rafRef.current = null;
            }
            workingResponses = evt.result.responses;
            setResult(evt.result);
            setUsage({ used: evt.result.dailyUsed, limit: evt.result.dailyLimit });
            setStreamingModels({});
            onResultReady?.(trimmed, evt.result.responses, {
              conversationId: evt.result.conversationId ?? currentMeta.conversationId,
              messageId: evt.result.messageId ?? currentMeta.messageId,
              dailyUsed: evt.result.dailyUsed,
              dailyLimit: evt.result.dailyLimit,
            });
          }
        }
      }

      if (!receivedAnyEvent && !controller.signal.aborted) {
        await runNonStreamingFallback(trimmed);
      }
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      if (isAbort) {
        if (workingResponses.length > 0) {
          workingResponses = workingResponses.map((r) => {
            if (finishedModels.has(r.modelId)) return r;
            const hasText = Boolean(r.text && r.text.trim().length > 0);
            return {
              ...r,
              status: hasText ? 'PARTIAL' : 'CANCELLED',
              errorMessage: hasText ? 'Stopped by user; partial text preserved.' : 'Cancelled by user.',
              latencyMs: Math.max(r.latencyMs, Math.round(performance.now() - requestStartMs)),
            };
          });
          flushWorkingResult();
          onResultReady?.(trimmed, workingResponses, {
            conversationId: currentMeta.conversationId,
            messageId: currentMeta.messageId,
            dailyUsed: currentMeta.dailyUsed,
            dailyLimit: currentMeta.dailyLimit,
          });
        }
      } else if (!receivedAnyEvent) {
        try {
          await runNonStreamingFallback(trimmed);
        } catch (fallbackErr) {
          const reason =
            fallbackErr instanceof Error && fallbackErr.message ? ` (${fallbackErr.message})` : '';
          setAskError(`Network error while calling Arena endpoint${reason}.`);
        }
      } else {
        setAskError('Stream interrupted. Partial responses were preserved.');
      }
    } finally {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      setStreamingModels({});
      setSubmitting(false);
      if (streamAbortRef.current === controller) {
        streamAbortRef.current = null;
      }
    }
  };

  const handleRegenerateSingle = async (modelId: string) => {
    if (!lastPrompt) return;
    setRegeneratingModel(modelId);
    try {
      const res = await apiFetch('/api/v1/arena/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: lastPrompt,
          taskCategory,
          autoRoute: false,
          modelIds: [modelId],
        }),
      });
      const parsed = await safeReadJson(res);
      const data = parsed.data as unknown as ArenaAskResult | null;
      if (res.ok && data?.responses?.[0]) {
        const updatedResp = data.responses[0];
        const next: ArenaAskResult = result
          ? {
              ...result,
              responses: result.responses.map((r) =>
                r.modelId === modelId ? updatedResp : r
              ),
              dailyUsed: data.dailyUsed,
            }
          : data;
        setResult(next);
        setUsage({ used: data.dailyUsed, limit: data.dailyLimit });
        onResultReady?.(lastPrompt, next.responses);
      } else {
        setAskError(
          parsed.data && typeof parsed.data.error === 'string'
            ? parsed.data.error
            : `Unable to regenerate model (HTTP ${res.status}).`
        );
      }
    } catch {
      setAskError('Network error while regenerating model response.');
    } finally {
      setRegeneratingModel(null);
    }
  };

  const handleRetryFailed = async () => {
    if (!lastPrompt || !result) return;
    const failedIds = result.responses.filter((r) => r.status !== 'SUCCESS').map((r) => r.modelId);
    if (failedIds.length === 0) return;
    setRetryingFailed(true);
    try {
      const res = await apiFetch('/api/v1/arena/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: lastPrompt,
          taskCategory,
          autoRoute: false,
          modelIds: failedIds,
        }),
      });
      const parsed = await safeReadJson(res);
      const data = parsed.data as unknown as ArenaAskResult | null;
      if (res.ok && data && Array.isArray(data.responses)) {
        const updatedById = new Map<string, ProviderResponse>();
        for (const r of data.responses) {
          updatedById.set(r.modelId, r);
        }
        const merged = result.responses.map((r) => updatedById.get(r.modelId) ?? r);
        const next: ArenaAskResult = {
          ...result,
          responses: merged,
          partialFailure: merged.some((r) => r.status !== 'SUCCESS'),
          dailyUsed: data.dailyUsed,
          dailyLimit: data.dailyLimit,
        };
        setResult(next);
        setUsage({ used: data.dailyUsed, limit: data.dailyLimit });
        onResultReady?.(lastPrompt, merged);
      } else {
        setAskError(
          parsed.data && typeof parsed.data.error === 'string'
            ? parsed.data.error
            : `Retry failed (HTTP ${res.status}).`
        );
      }
    } catch {
      setAskError('Network error while retrying failed models.');
    } finally {
      setRetryingFailed(false);
    }
  };

  const handleCopy = async (modelId: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedModel(modelId);
      setTimeout(() => setCopiedModel(null), 1600);
    } catch {
      setCopiedModel(null);
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div className="space-y-1">
          <p className="text-sm font-medium text-indigo-600 dark:text-indigo-400">
            Multi-Model AI Arena & Smart Router
          </p>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            Ask Once. Compare Side by Side.
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Streams parallel responses from Gemini, Groq, OpenRouter, OpenAI, and Anthropic with partial-failure preservation and daily quota enforcement.
          </p>
        </div>
        <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
          Daily quota: <strong className="text-slate-900 dark:text-slate-100">{usage.used} / {usage.limit}</strong>
        </div>
      </div>

      {/* Prompt Composer */}
      <form
        onSubmit={handleAsk}
        className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-5"
      >
        <div className="space-y-2">
          <label htmlFor="arena-prompt" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
            Your Prompt
          </label>
          <textarea
            id="arena-prompt"
            rows={4}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !submitting) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
            placeholder="Example: Compare the trade-offs of SQL vs NoSQL for storing chat history and evaluation rubrics in a SaaS app."
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 p-3.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-500 dark:placeholder:text-slate-400 resize-y"
          />
          {!result && !prompt.trim() && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <span className="text-[11px] text-slate-500 dark:text-slate-400">Try:</span>
              {STARTER_PROMPTS.map((starter) => (
                <button
                  key={starter.label}
                  type="button"
                  onClick={() => {
                    setPrompt(starter.prompt);
                    setTaskCategory(starter.task);
                  }}
                  className="px-2.5 py-1 text-[11px] rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 hover:border-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 transition-colors cursor-pointer"
                >
                  {starter.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Task Router & Model Selector */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          <div className="lg:col-span-4 space-y-2">
            <label htmlFor="arena-task" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Task Category (Smart Router)
            </label>
            <select
              id="arena-task"
              value={taskCategory}
              onChange={(e) => setTaskCategory(e.target.value as TaskCategory)}
              className="w-full h-10 px-3 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            >
              {TASKS.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-8 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
                {autoRoute
                  ? `Smart Router picks 3 fast models (from ${activeModels.length} free ready)`
                  : `Selected ${selectedModels.length} / ${MAX_MANUAL_MODELS} max (${activeModels.length} free ready)`}
              </span>
              <div className="flex items-center gap-2">
                {activeModels.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setAutoRoute(false);
                      const byProvider = new Map<string, ModelInfo[]>();
                      for (const m of activeModels) {
                        const list = byProvider.get(m.provider) ?? [];
                        list.push(m);
                        byProvider.set(m.provider, list);
                      }
                      const picked: string[] = [];
                      let round = 0;
                      while (picked.length < 4 && picked.length < activeModels.length) {
                        let added = false;
                        for (const list of byProvider.values()) {
                          if (list[round] && picked.length < 4) {
                            picked.push(list[round].id);
                            added = true;
                          }
                        }
                        if (!added) break;
                        round += 1;
                      }
                      setSelectedModels(picked);
                    }}
                    className="text-xs font-medium px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    Select Ready Free ({Math.min(activeModels.length, 4)})
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setAutoRoute((a) => !a)}
                  className={`text-xs font-medium px-2.5 py-1 rounded-md border transition-colors cursor-pointer ${
                    autoRoute
                      ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {autoRoute ? 'Smart Router: On' : 'Smart Router: Off'}
                </button>
              </div>
            </div>

            {activeModels.length > 0 && (
              <div className="space-y-2">
                {autoRoute && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Smart Router automatically runs 1 fast model per provider (Gemini, Groq, OpenRouter). Click any model below to choose up to {MAX_MANUAL_MODELS} manually.
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  {activeModels.map((m) => {
                    const selected = !autoRoute && selectedModels.includes(m.id);
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => toggleModel(m.id)}
                        className={`px-3 py-1.5 text-xs rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          selected
                            ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 font-medium'
                            : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 hover:border-slate-400'
                        }`}
                      >
                        {m.displayName}
                        {m.speedHint ? ` · ${m.speedHint}` : ''}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {optionalModels.length > 0 && (
              <details className="text-xs">
                <summary className="cursor-pointer text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 select-none">
                  Additional API-key models ({optionalModels.length}: OpenAI, Anthropic)
                </summary>
                <div className="flex flex-wrap gap-2 mt-2">
                  {optionalModels.map((m) => {
                    const selected = !autoRoute && selectedModels.includes(m.id);
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => toggleModel(m.id)}
                        className={`px-2.5 py-1 text-[11px] rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          selected
                            ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 font-medium'
                            : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400 hover:border-slate-400'
                        }`}
                      >
                        {m.displayName}
                      </button>
                    );
                  })}
                </div>
              </details>
            )}
          </div>
        </div>

        {askError && (
          <div className="rounded-lg border border-red-200 dark:border-red-900/70 bg-red-50 dark:bg-red-950/30 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300">
            {askError}
          </div>
        )}

        {looksLikeImageRequest && !remoteMode && (
          <div className="rounded-lg border border-indigo-200 dark:border-indigo-900/70 bg-indigo-50/70 dark:bg-indigo-950/30 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-indigo-900 dark:text-indigo-200">
              Looks like you want a visual! You can generate an AI image or fetch real photos directly here.
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={inlineImgLoading !== null}
                onClick={() => void handleInlineGenerateImage()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white font-medium cursor-pointer"
              >
                {inlineImgLoading === 'generate' ? <Loader2 className="w-3 h-3 animate-spin" /> : <Wand2 className="w-3 h-3" />}
                Generate Image
              </button>
              <button
                type="button"
                disabled={inlineImgLoading !== null}
                onClick={() => void handleInlineSearchPhotos()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 font-medium cursor-pointer"
              >
                {inlineImgLoading === 'search' ? <Loader2 className="w-3 h-3 animate-spin" /> : <Search className="w-3 h-3" />}
                Fetch Photos
              </button>
            </div>
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            {!remoteMode && (
              <>
                <button
                  type="button"
                  disabled={inlineImgLoading !== null || !prompt.trim()}
                  onClick={() => void handleInlineGenerateImage()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                >
                  {inlineImgLoading === 'generate' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />}
                  Generate Image
                </button>
                <button
                  type="button"
                  disabled={inlineImgLoading !== null || !prompt.trim()}
                  onClick={() => void handleInlineSearchPhotos()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                >
                  {inlineImgLoading === 'search' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />}
                  Fetch Photos
                </button>
              </>
            )}
            <span className="text-xs text-slate-500 dark:text-slate-400 hidden lg:inline">
              Ctrl/⌘ + Enter to run models
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {submitting && (
              <button
                type="button"
                onClick={handleStopStream}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-sm font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                Stop
              </button>
            )}
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-medium rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              {submitting ? 'Streaming...' : 'Run Arena Query'}
            </button>
          </div>
        </div>
      </form>

      {/* Inline AI Image / Reference Photo Results */}
      {(inlineImgError || inlineGenImage || inlinePhotoHits.length > 0) && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
              <ImageIcon className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <span>Images &amp; Visuals</span>
            </div>
            <div className="flex items-center gap-2">
              {onOpenImageStudio && (
                <button
                  type="button"
                  onClick={onOpenImageStudio}
                  className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline font-medium cursor-pointer"
                >
                  Open Image Studio
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setInlineImgError(null);
                  setInlineGenImage(null);
                  setInlinePhotoHits([]);
                }}
                className="p-1 rounded text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                aria-label="Clear images"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {inlineImgError && (
            <div className="rounded-lg border border-amber-200 dark:border-amber-900/70 bg-amber-50 dark:bg-amber-950/30 p-3 text-xs text-amber-800 dark:text-amber-300">
              {inlineImgError}
            </div>
          )}

          {inlineGenImage && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span>
                  AI Generated ({inlineGenImage.providerUsed === 'pollinations' ? 'Pollinations Free' : 'AI Horde SD'}) · {inlineGenImage.width}×{inlineGenImage.height}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const ext = inlineGenImage.mimeType === 'image/png' ? 'png' : inlineGenImage.mimeType === 'image/webp' ? 'webp' : 'jpg';
                    const a = document.createElement('a');
                    a.href = inlineGenImage.dataUrl;
                    a.download = `nexora-image-${inlineGenImage.seed}.${ext}`;
                    a.click();
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <Download className="w-3 h-3" />
                  Download
                </button>
              </div>
              <div className="flex justify-center rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-2">
                <img
                  src={inlineGenImage.dataUrl}
                  alt={inlineGenImage.prompt}
                  className="max-h-96 rounded object-contain"
                />
              </div>
            </div>
          )}

          {inlinePhotoHits.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Real reference photos &amp; diagrams for <strong>{inlinePhotoQuery}</strong> (Wikimedia / Wikipedia)
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {inlinePhotoHits.map((hit) => (
                  <a
                    key={`${hit.title}-${hit.pageUrl}`}
                    href={hit.fullImageUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="group rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 overflow-hidden hover:border-indigo-400 transition-colors"
                  >
                    <div className="h-32 bg-white dark:bg-slate-900 flex items-center justify-center p-1.5 border-b border-slate-200 dark:border-slate-800">
                      <img
                        src={hit.thumbnailUrl}
                        alt={hit.title}
                        loading="lazy"
                        className="max-h-full max-w-full object-contain"
                      />
                    </div>
                    <div className="p-2 flex items-center justify-between gap-1 text-[11px] font-medium text-slate-800 dark:text-slate-200">
                      <span className="truncate">{hit.title}</span>
                      <ExternalLink className="w-3 h-3 shrink-0 text-slate-400 group-hover:text-indigo-500" />
                    </div>
                  </a>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Results Area */}
      {result && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-50">
                Side-by-Side Model Responses
              </h2>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Task: {result.taskCategory} · {result.responses.length} model{result.responses.length === 1 ? '' : 's'}
                {result.partialFailure ? ' · Partial failure reported' : ''}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {result.partialFailure && !submitting && (
                <button
                  type="button"
                  onClick={handleRetryFailed}
                  disabled={retryingFailed}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-950/60 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${retryingFailed ? 'animate-spin' : ''}`} />
                  Retry Failed ({result.responses.filter((r) => r.status !== 'SUCCESS').length})
                </button>
              )}
              {onOpenComparison && result.responses.some((r) => r.status === 'SUCCESS') && (
                <button
                  type="button"
                  onClick={onOpenComparison}
                  className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Scale className="w-3.5 h-3.5" />
                  Evaluate & Debate
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Mobile segmented tab switcher */}
          {result.responses.length > 1 && (
            <div className="md:hidden space-y-1.5">
              <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                All {result.responses.length} responses ({result.responses.filter((r) => !streamingModels[r.modelId] && r.status === 'SUCCESS').length} done) — tap a model tab to switch:
              </p>
              <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-200/70 dark:bg-slate-800/80 overflow-x-auto">
                {result.responses.map((resp, idx) => {
                  const isStreaming = Boolean(streamingModels[resp.modelId]);
                  return (
                    <button
                      key={resp.modelId}
                      type="button"
                      onClick={() => setMobileTabIdx(idx)}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer ${
                        mobileTabIdx === idx
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {isStreaming ? (
                        <Loader2 className="w-3 h-3 animate-spin text-indigo-500" />
                      ) : resp.status === 'SUCCESS' ? (
                        <CheckCircle2 className="w-3 h-3 text-emerald-500" />
                      ) : (
                        <AlertTriangle className="w-3 h-3 text-amber-500" />
                      )}
                      {resp.modelDisplayName}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div
            className={`grid grid-cols-1 gap-5 ${
              result.responses.length === 1
                ? 'md:grid-cols-1'
                : result.responses.length === 2
                ? 'md:grid-cols-2'
                : 'md:grid-cols-2 xl:grid-cols-3'
            }`}
          >
            {result.responses.map((resp, idx) => {
              const hiddenOnMobile = result.responses.length > 1 && idx !== mobileTabIdx;
              return (
                <article
                  key={resp.modelId}
                  className={`${hiddenOnMobile ? 'hidden md:flex' : 'flex'} min-w-0 flex-col rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 overflow-hidden`}
                >
                  <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {resp.modelDisplayName}
                      </h3>
                      <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                        {resp.provider}
                        {streamingModels[resp.modelId] && ttftMs[resp.modelId]
                          ? ` · first token ${ttftMs[resp.modelId].toLocaleString()} ms`
                          : ` · ${resp.latencyMs.toLocaleString()} ms`}
                        {ttftMs[resp.modelId] && !streamingModels[resp.modelId]
                          ? ` (TTFT ${ttftMs[resp.modelId].toLocaleString()} ms)`
                          : ''}
                        {resp.outputTokens ? ` · ${resp.outputTokens} out tokens` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {resp.text && (
                        <button
                          type="button"
                          onClick={() => handleCopy(resp.modelId, resp.text!)}
                          className="p-1.5 rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          aria-label={`Copy ${resp.modelDisplayName} response`}
                        >
                          {copiedModel === resp.modelId ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleRegenerateSingle(resp.modelId)}
                        disabled={regeneratingModel === resp.modelId}
                        className="p-1.5 rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                        aria-label={`Regenerate ${resp.modelDisplayName}`}
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${
                            regeneratingModel === resp.modelId ? 'animate-spin' : ''
                          }`}
                        />
                      </button>
                    </div>
                  </div>

                  <div className="p-4 flex-1 text-sm leading-relaxed">
                    {streamingModels[resp.modelId] ? (
                      resp.text ? (
                        <FormattedResponse content={resp.text} streaming />
                      ) : (
                        <span className="inline-flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          Waiting for first token...
                        </span>
                      )
                    ) : resp.status === 'SUCCESS' && resp.text ? (
                      <FormattedResponse content={resp.text} />
                    ) : (
                      <div className="space-y-2 text-xs text-slate-600 dark:text-slate-400">
                        <div className="inline-flex items-center gap-1.5 font-semibold text-amber-700 dark:text-amber-400">
                          <AlertTriangle className="w-4 h-4" />
                          <span>{resp.status.replace('_', ' ')}</span>
                        </div>
                        <p>{resp.errorMessage || 'Provider could not complete this request.'}</p>
                        {resp.errorCode && (
                          <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                            Code: {resp.errorCode}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      {/* Optional Web Research & Citations (Spring Boot production backend) */}
      {remoteMode && (
        <details
          className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-3"
          onToggle={(e) => {
            if ((e.currentTarget as HTMLDetailsElement).open && userId && researchSavedSources.length === 0) {
              void nexoraApi
                .listResearchSources(10)
                .then((items) => {
                  if (Array.isArray(items)) {
                    setResearchSavedSources(
                      items as { id?: string; sourceTitle?: string; sourceUrl?: string; searchProvider?: string }[]
                    );
                  }
                })
                .catch(() => {
                  // Ignore non-critical history prefetch failure
                });
            }
          }}
        >
          <summary className="cursor-pointer flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100 select-none">
            <Globe className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            Web Research & Citations
          </summary>
          <div className="pt-3 space-y-3 border-t border-slate-200 dark:border-slate-800">
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={researchQuery}
                onChange={(e) => setResearchQuery(e.target.value)}
                placeholder="Search web sources to verify claims (requires Tavily or Brave server key)..."
                className="flex-1 h-9 px-3 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              />
              <button
                type="button"
                disabled={researchLoading || !researchQuery.trim() || !userId}
                onClick={async () => {
                  setResearchError(null);
                  setResearchLoading(true);
                  try {
                    const data = await nexoraApi.searchResearch({
                      query: researchQuery.trim(),
                      conversationId: result?.conversationId,
                      maxResults: 5,
                    });
                    setResearchHits(data.sources ?? []);
                    setResearchProvider(data.providerUsed);
                    setUsage({ used: data.dailyUsed, limit: data.dailyLimit });
                    if (data.untrustedContextBlock) {
                      setPrompt((prev) =>
                        prev.trim()
                          ? `${prev.trim()}\n\nReference these sources:\n${data.sources.map((s, i) => `[Source ${i + 1}] ${s.title} — ${s.url}`).join('\n')}`
                          : `Using the following sources, answer: ${researchQuery.trim()}\n\n${data.sources.map((s, i) => `[Source ${i + 1}] ${s.title} — ${s.url}`).join('\n')}`
                      );
                    }
                  } catch (err) {
                    setResearchError(err instanceof Error ? err.message : 'Research search failed.');
                  } finally {
                    setResearchLoading(false);
                  }
                }}
                className="inline-flex items-center justify-center gap-1.5 px-4 h-9 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white cursor-pointer shrink-0"
              >
                {researchLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Search Sources
              </button>
            </div>
            {!userId && (
              <p className="text-[11px] text-amber-700 dark:text-amber-400">
                Sign in to run authenticated web research searches.
              </p>
            )}
            {researchError && (
              <p className="text-xs text-red-600 dark:text-red-400">{researchError}</p>
            )}
            {researchHits.length > 0 && (
              <div className="space-y-2">
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Returned {researchHits.length} source{researchHits.length === 1 ? '' : 's'} via {researchProvider}.
                </p>
                <ul className="divide-y divide-slate-200 dark:divide-slate-800 rounded-md border border-slate-200 dark:border-slate-800">
                  {researchHits.map((hit, i) => (
                    <li key={hit.url} className="p-3 text-xs space-y-1">
                      <a
                        href={hit.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                      >
                        [Source {i + 1}] {hit.title || hit.url}
                      </a>
                      <p className="text-slate-600 dark:text-slate-300 leading-relaxed">{hit.snippet}</p>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {researchHits.length === 0 && researchSavedSources.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Recent Saved Sources</p>
                <ul className="space-y-1 text-xs">
                  {researchSavedSources.map((s, idx) => (
                    <li key={s.id ?? idx} className="truncate">
                      <a
                        href={s.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-indigo-600 dark:text-indigo-400 hover:underline"
                      >
                        {s.sourceTitle || s.sourceUrl}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </details>
      )}

      {/* Provider Availability Table */}
      <section className="space-y-3">
        <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2.5">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-50">
            Server Provider Availability
          </h2>
          <button
            type="button"
            onClick={() => loadProviders(true)}
            disabled={loadingProviders}
            className="inline-flex items-center gap-1.5 text-xs text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingProviders ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        {providerError ? (
          <div className="rounded-lg border border-red-200 dark:border-red-900/70 bg-red-50 dark:bg-red-950/30 p-4 text-xs text-red-700 dark:text-red-300">
            {providerError}
          </div>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-4 whitespace-nowrap">Provider</th>
                  <th className="py-2.5 px-4 whitespace-nowrap">Status</th>
                  <th className="py-2.5 px-4">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {providers.map((p) => (
                  <tr key={p.provider}>
                    <td className="py-3 px-4 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {p.displayName}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap text-xs">
                      {p.status === 'HEALTHY' ? (
                        <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-medium">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Healthy
                        </span>
                      ) : p.status === 'DEGRADED' ? (
                        <span className="inline-flex items-center gap-1.5 text-amber-700 dark:text-amber-400 font-medium">
                          <AlertTriangle className="w-3.5 h-3.5" />
                          Cooling Down
                        </span>
                      ) : p.status === 'UNCONFIGURED' ? (
                        <span className="inline-flex items-center gap-1.5 text-amber-700 dark:text-amber-400 font-medium">
                          <AlertTriangle className="w-3.5 h-3.5" />
                          Unconfigured
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-red-700 dark:text-red-400 font-medium">
                          <XCircle className="w-3.5 h-3.5" />
                          Unavailable
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300">{p.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
