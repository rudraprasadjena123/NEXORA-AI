import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Eye,
  GitBranch,
  History,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  Square,
  Trash2,
  Users,
} from 'lucide-react';
import { FormattedResponse } from './FormattedResponse';
import { apiJson, isRemoteBackendConfigured } from '../lib/apiClient';
import {
  nexoraApi,
  type MultiAgentEvidenceLinkDto,
  type MultiAgentExecutionDto,
  type MultiAgentPlanDto,
  type MultiAgentSessionDetailDto,
  type MultiAgentSessionSummaryDto,
  type MultiAgentStrategy,
} from '../lib/nexoraApi';

import { getPlanDefinition, type PlanTier } from '../lib/plans';

interface MultiAgentViewProps {
  userId: string | null;
  planTier?: PlanTier;
  onOpenUpgrade?: () => void;
  onRequestSignIn?: () => void;
  onSessionCompleted?: (session: { id: string; prompt: string; strategy: MultiAgentStrategy; finalAnswer: string }) => void;
}

const STRATEGIES: {
  key: MultiAgentStrategy;
  label: string;
  description: string;
  rounds: string;
}[] = [
  {
    key: 'PARALLEL',
    label: 'Parallel',
    description: 'Independent specialists analyze concurrently, then converge.',
    rounds: '1 round',
  },
  {
    key: 'DEBATE',
    label: 'Debate',
    description: 'Opening positions followed by cross-critique and rebuttal.',
    rounds: '2 rounds',
  },
  {
    key: 'SEQUENTIAL',
    label: 'Sequential',
    description: 'Ordered pipeline where each role builds on the previous stage.',
    rounds: '1 round',
  },
  {
    key: 'CONSENSUS',
    label: 'Consensus',
    description: 'Parallel proposals reconciled into agreed points and disagreements.',
    rounds: '2 rounds',
  },
  {
    key: 'RESEARCH_ASSISTED',
    label: 'Research-Assisted',
    description: 'Grounds the team with web research when search keys are configured.',
    rounds: '1 round',
  },
];

const AGENT_COUNTS: (2 | 4 | 6 | 8)[] = [2, 4, 6, 8];

interface LiveAgentState {
  executionId: string;
  agentSlot: number;
  roleKey: string;
  stageIndex: number;
  roundNumber: number;
  modelCode: string;
  providerKey: string;
  status: 'PENDING' | 'RUNNING' | 'SUCCESS' | 'PARTIAL' | 'CANCELLED' | 'TIMEOUT' | 'RATE_LIMITED' | 'ERROR' | 'SKIPPED' | 'BUDGET_EXCEEDED';
  latencyMs?: number | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  costDisplay: string;
  fallbackUsed: boolean;
  citationLabel?: string | null;
  outputText?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
}

interface PreviewArenaResponse {
  responses: {
    modelId: string;
    provider: string;
    modelDisplayName: string;
    status: string;
    text?: string;
    errorCode?: string;
    errorMessage?: string;
    latencyMs?: number;
    inputTokens?: number;
    outputTokens?: number;
  }[];
}

function formatRoleLabel(roleKey: string): string {
  return roleKey
    .toLowerCase()
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function formatDuration(ms?: number | null): string {
  if (ms === null || ms === undefined) return '—';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function statusBadgeClass(status: string): string {
  switch (status) {
    case 'COMPLETED':
    case 'SUCCESS':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900';
    case 'RUNNING':
      return 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-900';
    case 'PARTIAL':
    case 'TIMEOUT':
    case 'BUDGET_EXCEEDED':
      return 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900';
    case 'CANCELLED':
    case 'SKIPPED':
      return 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700';
    case 'ERROR':
    case 'FAILED':
    case 'RATE_LIMITED':
      return 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-900';
    default:
      return 'bg-slate-50 text-slate-600 border-slate-200 dark:bg-slate-900 dark:text-slate-400 dark:border-slate-800';
  }
}

export function MultiAgentView({
  userId,
  planTier = 'FREE',
  onOpenUpgrade,
  onRequestSignIn,
  onSessionCompleted,
}: MultiAgentViewProps) {
  const remoteMode = isRemoteBackendConfigured();
  const activePlan = getPlanDefinition(planTier);

  const [activeTab, setActiveTab] = useState<'studio' | 'history'>('studio');
  const [prompt, setPrompt] = useState('');
  const [strategy, setStrategy] = useState<MultiAgentStrategy>(planTier === 'PRO' ? 'DEBATE' : 'PARALLEL');
  const [agentCount, setAgentCount] = useState<2 | 4 | 6 | 8>(planTier === 'PRO' ? 4 : 2);
  const [preferLowCost, setPreferLowCost] = useState(false);

  const [plan, setPlan] = useState<MultiAgentPlanDto | null>(null);
  const [planning, setPlanning] = useState(false);
  const [running, setRunning] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [sessionStatus, setSessionStatus] = useState<string | null>(null);
  const [stageNotice, setStageNotice] = useState<string | null>(null);
  const [agents, setAgents] = useState<LiveAgentState[]>([]);
  const [finalAnswer, setFinalAnswer] = useState<string | null>(null);
  const [uncertaintyNotes, setUncertaintyNotes] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [evidenceLinks, setEvidenceLinks] = useState<MultiAgentEvidenceLinkDto[]>([]);
  const [metrics, setMetrics] = useState<{
    callsExecuted: number;
    quotaCharged: number;
    inputTokens: number;
    outputTokens: number;
    costDisplay: string;
  } | null>(null);

  const [expandedExecs, setExpandedExecs] = useState<Set<string>>(new Set());
  const [highlightedExecId, setHighlightedExecId] = useState<string | null>(null);

  const [history, setHistory] = useState<MultiAgentSessionSummaryDto[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const execCardRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const selectedStrategy = useMemo(
    () => STRATEGIES.find((s) => s.key === strategy) ?? STRATEGIES[0],
    [strategy]
  );

  const loadHistory = async () => {
    if (!remoteMode || !userId) return;
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const res = await nexoraApi.listMultiAgentSessions(0, 25);
      setHistory(res.content ?? []);
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : 'Unable to load multi-agent session history.');
    } finally {
      setHistoryLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'history' && remoteMode && userId) {
      void loadHistory();
    }
  }, [activeTab, remoteMode, userId]);

  useEffect(() => {
    if (!activePlan.allowedStrategies.includes(strategy)) {
      setStrategy('PARALLEL');
    }
    if (agentCount > activePlan.maxMultiAgentCount) {
      setAgentCount(activePlan.maxMultiAgentCount);
    }
  }, [planTier, activePlan.allowedStrategies, activePlan.maxMultiAgentCount, strategy, agentCount]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const resetRunOutput = () => {
    setError(null);
    setSessionStatus(null);
    setStageNotice(null);
    setAgents([]);
    setFinalAnswer(null);
    setUncertaintyNotes(null);
    setWarnings([]);
    setEvidenceLinks([]);
    setMetrics(null);
    setActiveSessionId(null);
    setExpandedExecs(new Set());
    setHighlightedExecId(null);
  };

  const applySessionDetail = (detail: MultiAgentSessionDetailDto) => {
    setActiveSessionId(detail.id);
    setSessionStatus(detail.status);
    setStrategy(detail.strategy);
    if (AGENT_COUNTS.includes(detail.requestedAgents as 2 | 4 | 6 | 8)) {
      setAgentCount(detail.requestedAgents as 2 | 4 | 6 | 8);
    }
    setFinalAnswer(detail.finalAnswer ?? null);
    setUncertaintyNotes(detail.uncertaintyNotes ?? null);
    setEvidenceLinks(detail.evidenceLinks ?? []);
    setMetrics({
      callsExecuted: detail.callsExecuted,
      quotaCharged: detail.quotaCharged,
      inputTokens: detail.inputTokensTotal,
      outputTokens: detail.outputTokensTotal,
      costDisplay: detail.cost?.display || 'unknown',
    });
    const mappedAgents: LiveAgentState[] = (detail.executions ?? []).map((e: MultiAgentExecutionDto) => ({
      executionId: e.id,
      agentSlot: e.agentSlot,
      roleKey: e.roleKey,
      stageIndex: e.stageIndex,
      roundNumber: e.roundNumber,
      modelCode: e.modelId,
      providerKey: e.providerId,
      status: e.status as LiveAgentState['status'],
      latencyMs: e.latencyMs,
      inputTokens: e.inputTokens,
      outputTokens: e.outputTokens,
      costDisplay: e.cost?.display || 'unknown',
      fallbackUsed: e.fallbackUsed,
      outputText: e.outputText,
      errorCode: e.errorCode,
      errorMessage: e.errorMessage,
    }));
    setAgents(mappedAgents);
    setExpandedExecs(new Set(mappedAgents.slice(0, 2).map((a) => a.executionId)));
  };

  const handlePreviewPlan = async () => {
    const trimmed = prompt.trim();
    if (!trimmed) {
      setError('Enter a question before previewing the execution plan.');
      return;
    }
    if (remoteMode && !userId) {
      setError('Sign in to preview a plan from the Spring Boot backend.');
      return;
    }
    setError(null);
    setPlanning(true);
    try {
      if (!remoteMode) {
        const previewStages =
          strategy === 'DEBATE'
            ? [
                {
                  stageIndex: 0,
                  stageName: 'Opening Positions',
                  roundNumber: 1,
                  parallel: true,
                  requiresPeerOutputs: false,
                  finalSynthesisStage: false,
                  slots: buildPreviewSlots(agentCount),
                },
                {
                  stageIndex: 1,
                  stageName: 'Synthesis & Verdict',
                  roundNumber: 2,
                  parallel: false,
                  requiresPeerOutputs: true,
                  finalSynthesisStage: true,
                  slots: [
                    {
                      agentSlot: agentCount,
                      roleKey: 'FINAL_JUDGE',
                      roleDisplayName: 'Final Judge',
                      purpose: 'Synthesize perspectives and call out disagreements',
                      modelCode: 'auto-selected',
                      providerKey: 'preview',
                      systemPromptVersion: 'v1.0',
                      maxOutputTokens: 2048,
                      temperature: 0.1,
                      modelReused: false,
                    },
                  ],
                },
              ]
            : [
                {
                  stageIndex: 0,
                  stageName: 'Specialist Analysis',
                  roundNumber: 1,
                  parallel: strategy !== 'SEQUENTIAL',
                  requiresPeerOutputs: false,
                  finalSynthesisStage: false,
                  slots: buildPreviewSlots(agentCount),
                },
                {
                  stageIndex: 1,
                  stageName: 'Final Synthesis',
                  roundNumber: 1,
                  parallel: false,
                  requiresPeerOutputs: true,
                  finalSynthesisStage: true,
                  slots: [
                    {
                      agentSlot: agentCount,
                      roleKey: 'FINAL_JUDGE',
                      roleDisplayName: 'Final Judge',
                      purpose: 'Deliver unified answer with explicit uncertainties',
                      modelCode: 'auto-selected',
                      providerKey: 'preview',
                      systemPromptVersion: 'v1.0',
                      maxOutputTokens: 2048,
                      temperature: 0.1,
                      modelReused: false,
                    },
                  ],
                },
              ];
        const plannedCalls = previewStages.reduce((sum, s) => sum + s.slots.length, 0);
        setPlan({
          strategy,
          agentCount,
          stages: previewStages,
          plannedCalls,
          maxCalls: Math.min(12, plannedCalls + 1),
          maxRounds: strategy === 'DEBATE' || strategy === 'CONSENSUS' ? 2 : 1,
          tokenBudget: 24000,
          maxSessionDurationMs: 120000,
          maxStageDurationMs: 60000,
          perCallTimeoutSeconds: 45,
          modelReuseCount: 0,
          quotaUnitsReserved: plannedCalls,
          cost: { status: 'UNKNOWN', display: 'unknown' },
          warnings: [
            'Running in Express preview mode (multi-agent orchestration runs through /api/v1/arena/ask). Set VITE_API_BASE_URL to connect directly to Spring Boot & MySQL persistence.',
            'Model pricing is not seeded; cost is reported as unknown.',
          ],
        });
        return;
      }

      const result = await nexoraApi.planMultiAgent({
        prompt: trimmed,
        strategy,
        agentCount,
        preferLowCost,
      });
      setPlan(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to generate execution plan.');
    } finally {
      setPlanning(false);
    }
  };

  const runPreviewOrchestration = async (trimmedPrompt: string, controller: AbortController) => {
    const slots = buildPreviewSlots(Math.min(agentCount, 4));
    const localSessionId = `preview-${Date.now()}`;
    setActiveSessionId(localSessionId);
    setSessionStatus('RUNNING');
    setStageNotice(`Stage 1: ${selectedStrategy.label} specialist analysis...`);

    const collected: LiveAgentState[] = [];
    let totalIn = 0;
    let totalOut = 0;
    let calls = 0;

    try {
      const stage1Prompt =
        `User Question:\n${trimmedPrompt}\n\n` +
        `Provide a structured, concise specialist analysis highlighting assumptions, key trade-offs, and risks.`;

      calls += slots.length;
      const stage1 = await apiJson<PreviewArenaResponse>('/api/v1/arena/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          prompt: stage1Prompt,
          taskCategory: 'reasoning',
          autoRoute: true,
          maxAgents: Math.min(slots.length, 4),
          fallbackEnabled: true,
        }),
      });

      (stage1.responses ?? []).forEach((r, idx) => {
        const slot = slots[idx] ?? {
          agentSlot: idx + 1,
          roleKey: idx === 0 ? 'ANALYST' : 'CRITICAL_REVIEWER',
        };
        const execId = `${localSessionId}-r1-${idx}`;
        totalIn += r.inputTokens ?? Math.ceil(stage1Prompt.length / 4);
        totalOut += r.outputTokens ?? (r.text ? Math.ceil(r.text.length / 4) : 0);
        collected.push({
          executionId: execId,
          agentSlot: slot.agentSlot,
          roleKey: slot.roleKey,
          stageIndex: 0,
          roundNumber: 1,
          modelCode: r.modelId,
          providerKey: r.provider,
          status: (r.status === 'SUCCESS' ? 'SUCCESS' : 'ERROR') as LiveAgentState['status'],
          latencyMs: r.latencyMs ?? 0,
          inputTokens: r.inputTokens ?? null,
          outputTokens: r.outputTokens ?? null,
          costDisplay: 'unknown',
          fallbackUsed: false,
          citationLabel: `[A${idx + 1}]`,
          outputText: r.text ?? null,
          errorCode: r.errorCode ?? null,
          errorMessage: r.errorMessage ?? null,
        });
      });
      setAgents([...collected]);
      setExpandedExecs(new Set(collected.map((a) => a.executionId)));

      const successful = collected.filter((a) => a.status === 'SUCCESS' && a.outputText);
      if (successful.length === 0) {
        setSessionStatus('FAILED');
        setError('No configured AI provider returned a successful response in preview mode.');
        return;
      }

      setStageNotice('Stage 2: Final Judge synthesis...');
      const peerContext = successful
        .map(
          (a) =>
            `${a.citationLabel ?? `[A${a.agentSlot}]`} (${formatRoleLabel(a.roleKey)}):\n${(a.outputText ?? '').slice(0, 1800)}`
        )
        .join('\n\n---\n\n');
      const synthPrompt =
        `You are the Final Judge. Synthesize the best answer to the question below using these independent specialist analyses. ` +
        `Explicitly note any disagreements or uncertainties and cite labels like [A1], [A2].\n\n` +
        `Question: ${trimmedPrompt}\n\n${peerContext}`;

      calls += 1;
      const synth = await apiJson<PreviewArenaResponse>('/api/v1/arena/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          prompt: synthPrompt,
          taskCategory: 'reasoning',
          autoRoute: true,
          maxAgents: 1,
          fallbackEnabled: true,
        }),
      });

      const verdict = synth.responses?.find((r) => r.status === 'SUCCESS' && r.text);
      if (verdict?.text) {
        const judgeExecId = `${localSessionId}-final`;
        totalIn += verdict.inputTokens ?? Math.ceil(synthPrompt.length / 4);
        totalOut += verdict.outputTokens ?? Math.ceil(verdict.text.length / 4);
        collected.push({
          executionId: judgeExecId,
          agentSlot: collected.length + 1,
          roleKey: 'FINAL_JUDGE',
          stageIndex: 1,
          roundNumber: strategy === 'DEBATE' || strategy === 'CONSENSUS' ? 2 : 1,
          modelCode: verdict.modelId,
          providerKey: verdict.provider,
          status: 'SUCCESS',
          latencyMs: verdict.latencyMs ?? 0,
          inputTokens: verdict.inputTokens ?? null,
          outputTokens: verdict.outputTokens ?? null,
          costDisplay: 'unknown',
          fallbackUsed: false,
          outputText: verdict.text,
        });
        setAgents([...collected]);
        setFinalAnswer(verdict.text);
        setSessionStatus(successful.length === (stage1.responses ?? []).length ? 'COMPLETED' : 'PARTIAL');
        setEvidenceLinks(
          successful.map((a) => ({
            agentExecutionId: judgeExecId,
            sourceType: 'AGENT_EXECUTION',
            sourceId: a.executionId,
            citationLabel: a.citationLabel ?? `[A${a.agentSlot}]`,
          }))
        );
        onSessionCompleted?.({
          id: localSessionId,
          prompt: trimmedPrompt,
          strategy,
          finalAnswer: verdict.text,
        });
      } else {
        setSessionStatus('PARTIAL');
        setFinalAnswer(successful.map((a) => `### ${a.citationLabel} ${formatRoleLabel(a.roleKey)}\n${a.outputText}`).join('\n\n'));
        setUncertaintyNotes('Final Judge stage did not return a response; displaying individual specialist outputs.');
      }

      setWarnings([
        'Executed via Express preview orchestrator. Connect VITE_API_BASE_URL for full Spring Boot DAG execution, server-side cancellation, and MySQL persistence.',
        'Model pricing is not seeded; cost is reported as unknown.',
      ]);
      setMetrics({
        callsExecuted: calls,
        quotaCharged: calls,
        inputTokens: totalIn,
        outputTokens: totalOut,
        costDisplay: 'unknown',
      });
      setStageNotice(null);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setSessionStatus('CANCELLED');
        setStageNotice('Run cancelled.');
        return;
      }
      setSessionStatus('FAILED');
      setError(err instanceof Error ? err.message : 'Preview multi-agent execution failed.');
    }
  };

  const handleRun = async () => {
    const trimmed = prompt.trim();
    if (!trimmed) {
      setError('Enter a question for the multi-agent team.');
      return;
    }
    if (remoteMode && !userId) {
      setError('Sign in to run a persisted multi-agent session.');
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    resetRunOutput();
    setRunning(true);
    setActiveTab('studio');

    if (!remoteMode) {
      try {
        await runPreviewOrchestration(trimmed, controller);
      } finally {
        setRunning(false);
        abortRef.current = null;
      }
      return;
    }

    try {
      const response = await nexoraApi.streamMultiAgent(
        {
          prompt: trimmed,
          strategy,
          agentCount,
          preferLowCost,
          clientRequestId: `ma-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        },
        controller.signal
      );

      if (!response.ok || !response.body) {
        let message = `Multi-agent request failed (${response.status}).`;
        try {
          const problem = (await response.json()) as { detail?: string; error?: string; message?: string };
          message = problem.detail || problem.error || problem.message || message;
        } catch {
          // ignore parse errors
        }
        throw new Error(message);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let latestSessionId: string | null = null;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() ?? '';

        for (const frame of frames) {
          const dataLines = frame
            .split(/\r?\n/)
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5).trim());
          if (dataLines.length === 0) continue;

          const rawJson = dataLines.join('\n');
          let evt: Record<string, unknown>;
          try {
            evt = JSON.parse(rawJson) as Record<string, unknown>;
          } catch {
            continue;
          }

          const type = String(evt.type || '');
          if (typeof evt.sessionId === 'string') {
            latestSessionId = evt.sessionId;
            setActiveSessionId(evt.sessionId);
          }

          if (type === 'session.started') {
            setSessionStatus('RUNNING');
            if (evt.plan) {
              setPlan(evt.plan as MultiAgentPlanDto);
            }
          } else if (type === 'stage.started') {
            setStageNotice(`Round ${String(evt.roundNumber ?? 1)} · ${String(evt.stageName ?? 'Running stage')}...`);
          } else if (type === 'stage.completed') {
            setStageNotice(`Completed ${String(evt.stageName ?? 'stage')} (${formatDuration(evt.durationMs as number)})`);
          } else if (type === 'agent.started') {
            const execId = String(evt.executionId || '');
            setAgents((prev) => {
              if (prev.some((a) => a.executionId === execId)) return prev;
              return [
                ...prev,
                {
                  executionId: execId,
                  agentSlot: Number(evt.agentSlot ?? 0),
                  roleKey: String(evt.roleKey ?? 'ANALYST'),
                  stageIndex: Number(evt.stageIndex ?? 0),
                  roundNumber: Number(evt.roundNumber ?? 1),
                  modelCode: String(evt.modelCode ?? ''),
                  providerKey: String(evt.providerKey ?? ''),
                  status: 'RUNNING',
                  costDisplay: 'unknown',
                  fallbackUsed: false,
                },
              ];
            });
          } else if (type === 'agent.completed') {
            const execId = String(evt.executionId || '');
            const costObj = evt.cost as { display?: string } | undefined;
            setAgents((prev) =>
              prev.map((a) =>
                a.executionId === execId
                  ? {
                      ...a,
                      status: String(evt.status ?? 'SUCCESS') as LiveAgentState['status'],
                      modelCode: String(evt.modelCode ?? a.modelCode),
                      latencyMs: (evt.latencyMs as number | undefined) ?? a.latencyMs,
                      inputTokens: (evt.inputTokens as number | undefined) ?? a.inputTokens,
                      outputTokens: (evt.outputTokens as number | undefined) ?? a.outputTokens,
                      costDisplay: costObj?.display || 'unknown',
                      fallbackUsed: Boolean(evt.fallbackUsed),
                      citationLabel: (evt.citationLabel as string | undefined) ?? a.citationLabel,
                    }
                  : a
              )
            );
          } else if (type === 'agent.skipped') {
            const execId = String(evt.executionId || '');
            setAgents((prev) => [
              ...prev.filter((a) => a.executionId !== execId),
              {
                executionId: execId,
                agentSlot: Number(evt.agentSlot ?? 0),
                roleKey: String(evt.roleKey ?? 'ANALYST'),
                stageIndex: 0,
                roundNumber: 0,
                modelCode: '—',
                providerKey: '—',
                status: 'SKIPPED',
                costDisplay: 'unknown',
                fallbackUsed: false,
                errorCode: String(evt.reason ?? 'SKIPPED'),
              },
            ]);
          } else if (type === 'agent.error') {
            const execId = String(evt.executionId || '');
            setAgents((prev) =>
              prev.map((a) =>
                a.executionId === execId
                  ? {
                      ...a,
                      status: 'ERROR',
                      errorCode: String(evt.errorCode ?? 'ERROR'),
                      errorMessage: String(evt.message ?? 'Agent execution error'),
                    }
                  : a
              )
            );
          } else if (type === 'session.finished') {
            setSessionStatus(String(evt.status ?? 'COMPLETED'));
            setFinalAnswer((evt.finalAnswer as string | undefined) ?? null);
            setUncertaintyNotes((evt.uncertaintyNotes as string | undefined) ?? null);
            setWarnings(Array.isArray(evt.warnings) ? (evt.warnings as string[]) : []);
            const costObj = evt.cost as { display?: string } | undefined;
            setMetrics({
              callsExecuted: Number(evt.callsExecuted ?? 0),
              quotaCharged: Number(evt.quotaCharged ?? 0),
              inputTokens: Number(evt.inputTokensTotal ?? 0),
              outputTokens: Number(evt.outputTokensTotal ?? 0),
              costDisplay: costObj?.display || 'unknown',
            });
            setStageNotice(null);
            if (latestSessionId && typeof evt.finalAnswer === 'string') {
              onSessionCompleted?.({
                id: latestSessionId,
                prompt: trimmed,
                strategy,
                finalAnswer: evt.finalAnswer,
              });
            }
          } else if (type === 'error') {
            setError(String(evt.error ?? 'Multi-agent execution failed.'));
            setSessionStatus('FAILED');
          }
        }
      }

      // Hydrate persisted full agent outputs and evidence links after SSE finishes
      if (latestSessionId) {
        try {
          const detail = await nexoraApi.getMultiAgentSession(latestSessionId);
          applySessionDetail(detail);
        } catch {
          // Keep live stream summary visible if follow-up fetch fails transiently
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setSessionStatus((prev) => prev || 'CANCELLED');
        setStageNotice('Run cancelled.');
      } else {
        setSessionStatus('FAILED');
        setError(err instanceof Error ? err.message : 'Unable to run multi-agent session.');
      }
    } finally {
      setRunning(false);
      setCancelling(false);
      abortRef.current = null;
    }
  };

  const handleCancel = async () => {
    setCancelling(true);
    try {
      if (remoteMode && activeSessionId) {
        await nexoraApi.cancelMultiAgentSession(activeSessionId).catch(() => undefined);
      }
      abortRef.current?.abort();
    } finally {
      setCancelling(false);
    }
  };

  const handleOpenHistorySession = async (sessionId: string) => {
    setError(null);
    try {
      const detail = await nexoraApi.getMultiAgentSession(sessionId);
      applySessionDetail(detail);
      setActiveTab('studio');
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : 'Unable to open session.');
    }
  };

  const handleDeleteHistorySession = async (sessionId: string) => {
    try {
      await nexoraApi.deleteMultiAgentSession(sessionId);
      setHistory((prev) => prev.filter((s) => s.id !== sessionId));
      if (activeSessionId === sessionId) {
        resetRunOutput();
      }
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : 'Unable to delete session.');
    }
  };

  const toggleExpand = (execId: string) => {
    setExpandedExecs((prev) => {
      const next = new Set(prev);
      if (next.has(execId)) next.delete(execId);
      else next.add(execId);
      return next;
    });
  };

  const jumpToCitation = (sourceId: string) => {
    setHighlightedExecId(sourceId);
    setExpandedExecs((prev) => new Set(prev).add(sourceId));
    const el = execCardRefs.current.get(sourceId);
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-5">
        <div>
          <h1
            className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-50"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            Multi-Agent Studio
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Coordinate 2 to 8 specialized AI roles across structured debate, consensus, sequential, parallel, or research-assisted workflows.
          </p>
        </div>

        <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-1 shrink-0 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setActiveTab('studio')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
              activeTab === 'studio'
                ? 'bg-indigo-600 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            Workspace
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('history')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'history'
                ? 'bg-indigo-600 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            Sessions
          </button>
        </div>
      </div>

      {remoteMode && !userId && (
        <div className="rounded-lg border border-indigo-200 dark:border-indigo-900 bg-indigo-50/70 dark:bg-indigo-950/30 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <p className="text-sm text-indigo-900 dark:text-indigo-200">
            Sign in with your NEXORA account to run persisted multi-agent sessions on the Spring Boot backend.
          </p>
          {onRequestSignIn && (
            <button
              type="button"
              onClick={onRequestSignIn}
              className="px-3.5 py-2 text-xs font-medium rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 shrink-0 cursor-pointer"
            >
              Sign In
            </button>
          )}
        </div>
      )}

      {activeTab === 'history' ? (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Saved Multi-Agent Sessions
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {remoteMode
                  ? 'Stored privately in MySQL under your authenticated account.'
                  : 'Connect VITE_API_BASE_URL to enable server-side session history across devices.'}
              </p>
            </div>
            {remoteMode && userId && (
              <button
                type="button"
                onClick={() => void loadHistory()}
                disabled={historyLoading}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${historyLoading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            )}
          </div>

          {historyError && (
            <div className="mx-5 mt-4 rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300">
              {historyError}
            </div>
          )}

          {!remoteMode ? (
            <div className="p-8 text-sm text-slate-500 dark:text-slate-400">
              Preview mode keeps runs in the active tab only. Production Spring Boot mode persists every session, agent execution, and evidence link.
            </div>
          ) : historyLoading ? (
            <div className="p-8 text-sm text-slate-500 dark:text-slate-400 flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" /> Loading sessions...
            </div>
          ) : history.length === 0 ? (
            <div className="p-8 text-sm text-slate-500 dark:text-slate-400">
              No multi-agent sessions saved yet. Run a workflow in the Workspace tab to see it here.
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {history.map((s) => (
                <div
                  key={s.id}
                  className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-slate-50 dark:hover:bg-slate-800/30 transition-colors"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        {s.strategy.replace('_', ' ')} · {s.requestedAgents} agents
                      </span>
                      <span
                        className={`inline-flex items-center px-2 py-0.5 text-[11px] font-medium border rounded ${statusBadgeClass(
                          s.status
                        )}`}
                      >
                        {s.status}
                      </span>
                      <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                        {s.callsExecuted} call{s.callsExecuted === 1 ? '' : 's'} · Cost: {s.cost?.display || 'unknown'}
                      </span>
                    </div>
                    {s.finalAnswerPreview && (
                      <p className="text-xs text-slate-600 dark:text-slate-300 truncate max-w-2xl">
                        {s.finalAnswerPreview}
                      </p>
                    )}
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                      {new Date(s.createdAt).toLocaleString()} · {formatDuration(s.durationMs)}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleOpenHistorySession(s.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      Inspect
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteHistorySession(s.id)}
                      disabled={s.status === 'RUNNING' || s.status === 'PLANNING'}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer disabled:opacity-40"
                      aria-label="Delete session"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      ) : (
        <div className="space-y-6">
          {/* Prompt & Controls */}
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 sm:p-6 space-y-5">
            <div>
              <label
                htmlFor="ma-prompt"
                className="block text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 mb-2"
              >
                Question or Decision Prompt
              </label>
              <textarea
                id="ma-prompt"
                rows={4}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="Ask a complex architectural, research, or strategic question for multiple specialized agents to analyze, challenge, and synthesize..."
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 py-3 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none"
                disabled={running}
              />
            </div>

            {/* Strategy Grid */}
            <div>
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 mb-2">
                Execution Strategy
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
                {STRATEGIES.map((item) => {
                  const active = item.key === strategy;
                  const locked = !activePlan.allowedStrategies.includes(item.key);
                  return (
                    <button
                      key={item.key}
                      type="button"
                      disabled={running}
                      onClick={() => {
                        if (locked) {
                          onOpenUpgrade?.();
                          return;
                        }
                        setStrategy(item.key);
                        setPlan(null);
                      }}
                      className={`text-left p-3 rounded-lg border transition-colors cursor-pointer disabled:opacity-60 ${
                        locked
                          ? 'border-slate-200 dark:border-slate-800 opacity-65 bg-slate-50 dark:bg-slate-950/20'
                          : active
                          ? 'border-indigo-600 bg-indigo-50/70 dark:bg-indigo-950/40'
                          : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 bg-white dark:bg-slate-950/40'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`text-xs font-semibold ${
                            active ? 'text-indigo-700 dark:text-indigo-300' : 'text-slate-900 dark:text-slate-100'
                          }`}
                        >
                          {item.label} {locked ? '(Pro)' : ''}
                        </span>
                        <span className="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                          {item.rounds}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] leading-snug text-slate-600 dark:text-slate-400">
                        {item.description}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Team Size & Options */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pt-1 border-t border-slate-200 dark:border-slate-800">
              <div className="flex flex-wrap items-center gap-4">
                <div className="flex items-center gap-2">
                  <Users className="w-4 h-4 text-slate-400" />
                  <span className="text-xs font-medium text-slate-600 dark:text-slate-300">Agents:</span>
                  <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-950">
                    {AGENT_COUNTS.map((count) => {
                      const locked = count > activePlan.maxMultiAgentCount;
                      return (
                        <button
                          key={count}
                          type="button"
                          disabled={running}
                          onClick={() => {
                            if (locked) {
                              onOpenUpgrade?.();
                              return;
                            }
                            setAgentCount(count);
                            setPlan(null);
                          }}
                          className={`px-3 py-1 text-xs font-semibold rounded-md tabular-nums cursor-pointer transition-colors ${
                            locked
                              ? 'text-slate-400 dark:text-slate-500 opacity-60'
                              : agentCount === count
                              ? 'bg-indigo-600 text-white'
                              : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                          }`}
                          title={locked ? 'Pro plan required (₹20/month)' : `${count} agents`}
                        >
                          {count}{locked ? '*' : ''}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={preferLowCost}
                    onChange={(e) => setPreferLowCost(e.target.checked)}
                    disabled={running}
                    className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  Prefer lower-cost routing
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => void handlePreviewPlan()}
                  disabled={planning || running}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
                >
                  {planning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <GitBranch className="w-3.5 h-3.5" />}
                  Preview Plan
                </button>

                {running ? (
                  <button
                    type="button"
                    onClick={() => void handleCancel()}
                    disabled={cancelling}
                    className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-rose-600 text-white hover:bg-rose-700 cursor-pointer disabled:opacity-60"
                  >
                    {cancelling ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Square className="w-3.5 h-3.5 fill-current" />}
                    Stop Run
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleRun()}
                    disabled={planning}
                    className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer disabled:opacity-50"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    Run {agentCount}-Agent Team
                  </button>
                )}
              </div>
            </div>

            {error && (
              <div className="rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2">
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}
          </section>

          {/* Dry-Run Execution Plan */}
          {plan && (
            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Layers className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Execution Plan · {plan.strategy.replace('_', ' ')} ({plan.agentCount} agents)
                  </h2>
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                  <span>{plan.plannedCalls} planned calls (max {plan.maxCalls})</span>
                  <span>{plan.quotaUnitsReserved} quota units reserved</span>
                  <span>Est. cost: <strong className="text-slate-900 dark:text-slate-100">{plan.cost.display}</strong></span>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {plan.stages.map((stage) => (
                  <div
                    key={stage.stageIndex}
                    className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        {stage.stageIndex + 1}. {stage.stageName}
                      </span>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                        R{stage.roundNumber} · {stage.parallel ? 'Parallel' : 'Serial'}
                      </span>
                    </div>
                    <ul className="space-y-1.5">
                      {stage.slots.map((slot) => (
                        <li key={`${stage.stageIndex}-${slot.agentSlot}-${slot.roleKey}`} className="text-xs text-slate-600 dark:text-slate-300">
                          <span className="font-medium text-slate-900 dark:text-slate-100">
                            {slot.roleDisplayName}
                          </span>{' '}
                          <span className="text-slate-500 dark:text-slate-400">· {slot.modelCode}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>

              {plan.warnings.length > 0 && (
                <div className="space-y-1 pt-1">
                  {plan.warnings.map((w, i) => (
                    <div key={i} className="text-xs text-amber-700 dark:text-amber-300 flex items-start gap-2">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* Live Status Banner */}
          {(running || sessionStatus) && (
            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                {running ? (
                  <Loader2 className="w-4 h-4 animate-spin text-indigo-600 dark:text-indigo-400" />
                ) : (
                  <CheckCircle2
                    className={`w-4 h-4 ${
                      sessionStatus === 'COMPLETED'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : sessionStatus === 'PARTIAL'
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-slate-500'
                    }`}
                  />
                )}
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      Session Status
                    </span>
                    <span
                      className={`inline-flex items-center px-2 py-0.5 text-[11px] font-medium border rounded ${statusBadgeClass(
                        sessionStatus || 'RUNNING'
                      )}`}
                    >
                      {sessionStatus || 'RUNNING'}
                    </span>
                  </div>
                  {stageNotice && (
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{stageNotice}</p>
                  )}
                </div>
              </div>

              {metrics && (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                  <span>{metrics.callsExecuted} calls</span>
                  <span>{metrics.quotaCharged} quota charged</span>
                  <span>{(metrics.inputTokens + metrics.outputTokens).toLocaleString()} tokens</span>
                  <span>Cost: <strong>{metrics.costDisplay}</strong></span>
                </div>
              )}
            </section>
          )}

          {/* Final Answer & Evidence Links */}
          {finalAnswer && (
            <section className="rounded-xl border border-indigo-200 dark:border-indigo-900/70 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-50">
                  Final Synthesized Answer
                </h2>
                {evidenceLinks.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {evidenceLinks.map((link, idx) => (
                      <button
                        key={`${link.sourceId}-${idx}`}
                        type="button"
                        onClick={() => jumpToCitation(link.sourceId)}
                        className="px-2 py-0.5 text-[11px] font-mono rounded border border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 cursor-pointer"
                      >
                        {link.citationLabel}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <FormattedResponse content={finalAnswer} />

              {(uncertaintyNotes || warnings.length > 0) && (
                <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
                  {uncertaintyNotes && (
                    <p className="text-xs text-amber-700 dark:text-amber-300">
                      <strong>Notes:</strong> {uncertaintyNotes}
                    </p>
                  )}
                  {warnings.map((w, idx) => (
                    <p key={idx} className="text-xs text-slate-500 dark:text-slate-400">
                      • {w}
                    </p>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* Individual Agent Executions */}
          {agents.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Agent Execution Trace ({agents.length})
              </h2>

              <div className="space-y-2.5">
                {agents.map((agent) => {
                  const isOpen = expandedExecs.has(agent.executionId);
                  const isHighlighted = highlightedExecId === agent.executionId;
                  return (
                    <div
                      key={agent.executionId}
                      ref={(el) => {
                        if (el) execCardRefs.current.set(agent.executionId, el);
                        else execCardRefs.current.delete(agent.executionId);
                      }}
                      className={`rounded-xl border transition-colors bg-white dark:bg-slate-900/70 overflow-hidden ${
                        isHighlighted
                          ? 'border-indigo-500 ring-1 ring-indigo-500/40'
                          : 'border-slate-200 dark:border-slate-800'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => toggleExpand(agent.executionId)}
                        className="w-full px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {isOpen ? (
                            <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                          ) : (
                            <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                          )}
                          {agent.citationLabel && (
                            <span className="font-mono text-[11px] font-semibold text-indigo-600 dark:text-indigo-400">
                              {agent.citationLabel}
                            </span>
                          )}
                          <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                            {formatRoleLabel(agent.roleKey)}
                          </span>
                          <span className="text-xs text-slate-500 dark:text-slate-400 truncate">
                            {agent.modelCode}
                          </span>
                          <span
                            className={`inline-flex items-center px-1.5 py-0.5 text-[10px] font-medium border rounded ${statusBadgeClass(
                              agent.status
                            )}`}
                          >
                            {agent.status}
                          </span>
                          {agent.fallbackUsed && (
                            <span className="text-[10px] font-medium text-amber-700 dark:text-amber-300">
                              fallback
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                          <span>R{agent.roundNumber}</span>
                          <span className="inline-flex items-center gap-1">
                            <Clock className="w-3 h-3" />
                            {formatDuration(agent.latencyMs)}
                          </span>
                          {(agent.inputTokens !== undefined && agent.inputTokens !== null) ||
                          (agent.outputTokens !== undefined && agent.outputTokens !== null) ? (
                            <span>{(agent.inputTokens ?? 0) + (agent.outputTokens ?? 0)} tok</span>
                          ) : null}
                          <span>{agent.costDisplay}</span>
                        </div>
                      </button>

                      {isOpen && (
                        <div className="px-4 pb-4 pt-2 border-t border-slate-100 dark:border-slate-800/80">
                          {agent.outputText ? (
                            <FormattedResponse content={agent.outputText} compact />
                          ) : agent.errorMessage || agent.errorCode ? (
                            <p className="text-xs text-rose-600 dark:text-rose-400">
                              {agent.errorCode ? `[${agent.errorCode}] ` : ''}
                              {agent.errorMessage || 'No output produced.'}
                            </p>
                          ) : agent.status === 'RUNNING' ? (
                            <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-2">
                              <Loader2 className="w-3.5 h-3.5 animate-spin" /> Waiting for agent output...
                            </p>
                          ) : (
                            <p className="text-xs text-slate-500 dark:text-slate-400">No output recorded.</p>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}

function buildPreviewSlots(count: number) {
  const roles = [
    { roleKey: 'ANALYST', roleDisplayName: 'Analyst', purpose: 'Structured logical analysis' },
    { roleKey: 'CRITICAL_REVIEWER', roleDisplayName: 'Critical Reviewer', purpose: 'Risks and counterarguments' },
    { roleKey: 'DEVELOPER', roleDisplayName: 'Developer', purpose: 'Concrete technical implementation' },
    { roleKey: 'STRATEGIST', roleDisplayName: 'Strategist', purpose: 'Trade-offs and phasing' },
    { roleKey: 'RESEARCHER', roleDisplayName: 'Researcher', purpose: 'Key facts and assumptions' },
    { roleKey: 'FACT_CHECKER', roleDisplayName: 'Fact Checker', purpose: 'Evidence verification' },
    { roleKey: 'SYNTHESIZER', roleDisplayName: 'Synthesizer', purpose: 'Draft synthesis' },
    { roleKey: 'FINAL_JUDGE', roleDisplayName: 'Final Judge', purpose: 'Final verdict' },
  ];
  return Array.from({ length: Math.max(1, count) }, (_, idx) => {
    const r = roles[idx % roles.length];
    return {
      agentSlot: idx + 1,
      roleKey: r.roleKey,
      roleDisplayName: r.roleDisplayName,
      purpose: r.purpose,
      modelCode: 'auto-selected',
      providerKey: 'preview',
      systemPromptVersion: 'v1.0',
      maxOutputTokens: 2048,
      temperature: 0.3,
      modelReused: false,
    };
  });
}
