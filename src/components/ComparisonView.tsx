import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Loader2,
  MessageSquareText,
  Scale,
  ShieldAlert,
} from 'lucide-react';
import type { ProviderResponse } from './ArenaView';
import { ApiError } from '../lib/apiClient';
import { nexoraApi } from '../lib/nexoraApi';
import { FormattedResponse } from './FormattedResponse';

export interface DisagreementItem {
  topic: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH';
  type: 'CONTRADICTION' | 'UNSUPPORTED_CLAIM' | 'SCOPE_GAP' | 'TONE_DIFF';
  modelsInvolved: string[];
  explanation: string;
  evidenceNote: string;
}

export interface RubricEntry {
  modelDisplayName: string;
  relevance: string;
  completeness: string;
  logicalConsistency: string;
  clarity: string;
  evidenceNote: string;
  missingInformation: string;
}

export interface JudgeEvaluationResult {
  judgeModelId: string;
  judgeModelName: string;
  evaluationType: 'JUDGE' | 'DEBATE_VERDICT';
  similarities: string[];
  disagreements: DisagreementItem[];
  rubric: RubricEntry[];
  consolidatedAnswer: string;
  uncertaintyNotes: string;
  disclaimer: string;
  latencyMs: number;
}

export interface DebateRunResult {
  initialResponses: ProviderResponse[];
  rebuttalResponses: ProviderResponse[];
  verdict: JudgeEvaluationResult;
  roundsExecuted: number;
  dailyUsed: number;
  dailyLimit: number;
}

interface ComparisonViewProps {
  question: string;
  responses: ProviderResponse[];
  evaluation: JudgeEvaluationResult | null;
  debate: DebateRunResult | null;
  conversationId?: string | null;
  messageId?: string | null;
  onSetEvaluation: (ev: JudgeEvaluationResult, meta?: { conversationId?: string; messageId?: string }) => void;
  onSetDebate: (db: DebateRunResult, meta?: { conversationId?: string; messageId?: string }) => void;
  onGoToArena: () => void;
}

const DEFAULT_JUDGE_MODELS = [
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite (Fastest Judge)' },
  { id: 'gemini-helium', label: 'Gemini Helium (Flash 4)' },
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
];

export function ComparisonView({
  question,
  responses,
  evaluation,
  debate,
  conversationId,
  messageId,
  onSetEvaluation,
  onSetDebate,
  onGoToArena,
}: ComparisonViewProps) {
  const [judgeModels, setJudgeModels] = useState(DEFAULT_JUDGE_MODELS);
  const [judgeModelId, setJudgeModelId] = useState('gemini-3.5-flash-lite');
  const [runningJudge, setRunningJudge] = useState(false);
  const [runningDebate, setRunningDebate] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    nexoraApi
      .getProviders()
      .then((data) => {
        const providers = data?.providers as
          | { models: { id: string; displayName: string; configured: boolean; tier?: string }[] }[]
          | undefined;
        if (!providers) return;
        const allConfigured = providers
          .flatMap((p) => p.models)
          .filter((m) => m.configured);
        const freeConfigured = allConfigured.filter((m) => m.tier !== 'api-key');
        const pool = freeConfigured.length > 0 ? freeConfigured : allConfigured;
        const active = pool.map((m) => ({
          id: m.id,
          label: `${m.displayName}${m.id === 'gemini-3.5-flash-lite' ? ' (Fastest Judge)' : ''}`,
        }));
        if (active.length > 0) setJudgeModels(active);
      })
      .catch(() => {
        // Keep default list on offline/network error
      });
  }, []);

  const successfulResponses = responses.filter((r) => r.status === 'SUCCESS' && r.text?.trim());
  const activeEval = debate?.verdict ?? evaluation;

  const handleRunJudge = async () => {
    setError(null);
    setRunningJudge(true);
    try {
      const data = await nexoraApi.evaluateJudge<{
        evaluation: JudgeEvaluationResult;
        conversationId?: string;
        messageId?: string;
      }>({
        question,
        responses: successfulResponses,
        judgeModelId,
        conversationId: conversationId ?? undefined,
        messageId: messageId ?? undefined,
      });
      onSetEvaluation(data.evaluation, {
        conversationId: data.conversationId,
        messageId: data.messageId,
      });
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Network error while calling /api/v1/evaluations/judge.'
      );
    } finally {
      setRunningJudge(false);
    }
  };

  const handleRunDebate = async () => {
    setError(null);
    setRunningDebate(true);
    try {
      const data = await nexoraApi.runDebate<
        DebateRunResult & { conversationId?: string; messageId?: string }
      >({
        question,
        initialResponses: successfulResponses.slice(0, 2),
        judgeModelId,
        conversationId: conversationId ?? undefined,
        messageId: messageId ?? undefined,
      });
      onSetDebate(data, {
        conversationId: data.conversationId,
        messageId: data.messageId,
      });
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Network error while calling /api/v1/debate/run.'
      );
    } finally {
      setRunningDebate(false);
    }
  };

  if (successfulResponses.length === 0) {
    return (
      <div className="space-y-6">
        <div className="border-b border-slate-200 dark:border-slate-800 pb-4 space-y-1">
          <p className="text-sm font-medium text-indigo-600 dark:text-indigo-400">
            Phase 5 Live · Comparison, AI Judge & Debate
          </p>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            AI Comparison & Debate Engine
          </h1>
        </div>
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-10 text-center space-y-3">
          <Scale className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            No model responses ready to compare
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            Run a prompt in the AI Arena first. Once at least one provider responds successfully, you can evaluate it with an independent AI Judge or run a bounded 1-round debate.
          </p>
          <button
            type="button"
            onClick={onGoToArena}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white cursor-pointer"
          >
            Open AI Arena
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="border-b border-slate-200 dark:border-slate-800 pb-4 space-y-1">
        <p className="text-sm font-medium text-indigo-600 dark:text-indigo-400">
          Phase 5 Live · Comparison, AI Judge & Bounded Debate
        </p>
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
          Disagreements, Rubric & Verdict
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Prompt: <span className="font-medium text-slate-900 dark:text-slate-100">{question}</span>
        </p>
      </div>

      {/* Controls */}
      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="space-y-1.5 flex-1 max-w-sm">
          <label htmlFor="judge-model" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            Independent Judge Model
          </label>
          <select
            id="judge-model"
            value={judgeModelId}
            onChange={(e) => setJudgeModelId(e.target.value)}
            className="w-full h-10 px-3 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          >
            {judgeModels.map((jm) => (
              <option key={jm.id} value={jm.id}>
                {jm.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={handleRunJudge}
            disabled={runningJudge || runningDebate}
            className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white cursor-pointer whitespace-nowrap shrink-0"
          >
            {runningJudge ? <Loader2 className="w-4 h-4 animate-spin" /> : <Scale className="w-4 h-4" />}
            {runningJudge ? 'Evaluating...' : 'Evaluate with AI Judge'}
          </button>
          <button
            type="button"
            onClick={handleRunDebate}
            disabled={runningJudge || runningDebate}
            className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-60 cursor-pointer whitespace-nowrap shrink-0"
          >
            {runningDebate ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <MessageSquareText className="w-4 h-4" />
            )}
            {runningDebate ? 'Running 1-Round Debate...' : 'Run 1-Round Debate'}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 dark:border-red-900/70 bg-red-50 dark:bg-red-950/30 p-4 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {/* Debate Rebuttals */}
      {debate && debate.rebuttalResponses.length > 0 && (
        <section className="space-y-3">
          <div className="border-b border-slate-200 dark:border-slate-800 pb-2">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-50">
              Round 2 Rebuttals (Capped at {debate.roundsExecuted} Round)
            </h2>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {debate.rebuttalResponses.map((r) => (
              <article
                key={r.modelId}
                className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-2"
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    {r.modelDisplayName} Rebuttal
                  </span>
                  <span className="font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                    {r.latencyMs.toLocaleString()} ms
                  </span>
                </div>
                <FormattedResponse content={r.text || r.errorMessage || ''} compact />
              </article>
            ))}
          </div>
        </section>
      )}

      {/* Active Evaluation Report */}
      {activeEval && (
        <div className="space-y-8">
          {/* Disclaimer */}
          <div className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/20 p-4 text-xs text-amber-800 dark:text-amber-300 flex items-start gap-2.5">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{activeEval.disclaimer}</span>
          </div>

          {/* Consolidated Answer */}
          <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-6 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-50">
                Consolidated Answer ({activeEval.evaluationType === 'DEBATE_VERDICT' ? 'Post-Debate Verdict' : 'Judge Synthesis'})
              </h2>
              <span className="font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                Judge: {activeEval.judgeModelName} · {activeEval.latencyMs.toLocaleString()} ms
              </span>
            </div>
            <FormattedResponse content={activeEval.consolidatedAnswer} />
            <div className="border-t border-slate-200 dark:border-slate-800 pt-3 text-xs text-slate-600 dark:text-slate-400">
              <strong className="text-slate-800 dark:text-slate-200">Uncertainty & Verification Notes: </strong>
              {activeEval.uncertaintyNotes}
            </div>
          </section>

          {/* Disagreements & Similarities */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <section className="lg:col-span-7 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-4">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-50">
                Detected Disagreements & Gaps ({activeEval.disagreements.length})
              </h2>
              {activeEval.disagreements.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No major contradictions were flagged across the evaluated responses.
                </p>
              ) : (
                <div className="divide-y divide-slate-200 dark:divide-slate-800">
                  {activeEval.disagreements.map((d, idx) => (
                    <div key={`${d.topic}-${idx}`} className="py-3.5 first:pt-0 last:pb-0 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sm font-medium text-slate-900 dark:text-slate-100">
                          {d.topic}
                        </span>
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 dark:text-amber-400">
                          <AlertTriangle className="w-3.5 h-3.5" />
                          {d.severity} · {d.type.replace('_', ' ')}
                        </span>
                      </div>
                      <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                        {d.explanation}
                      </p>
                      {d.evidenceNote && (
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          Evidence hint: {d.evidenceNote}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="lg:col-span-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-4">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-50">
                Shared Points ({activeEval.similarities.length})
              </h2>
              {activeEval.similarities.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Single-model evaluation or no overlapping claims extracted.
                </p>
              ) : (
                <ul className="space-y-2.5 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                  {activeEval.similarities.map((sim, idx) => (
                    <li key={idx} className="flex items-start gap-2">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                      <span>{sim}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          {/* Rubric Table */}
          {activeEval.rubric.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-50">
                Structured Comparison Rubric
              </h2>
              <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 font-semibold">
                      <th className="py-3 px-4 whitespace-nowrap">Model</th>
                      <th className="py-3 px-4">Relevance</th>
                      <th className="py-3 px-4">Completeness</th>
                      <th className="py-3 px-4">Logical Consistency</th>
                      <th className="py-3 px-4">Clarity</th>
                      <th className="py-3 px-4">Evidence / Missing Info</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {activeEval.rubric.map((row, idx) => (
                      <tr key={`${row.modelDisplayName}-${idx}`}>
                        <td className="py-3 px-4 font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                          {row.modelDisplayName}
                        </td>
                        <td className="py-3 px-4 text-slate-600 dark:text-slate-300">{row.relevance}</td>
                        <td className="py-3 px-4 text-slate-600 dark:text-slate-300">{row.completeness}</td>
                        <td className="py-3 px-4 text-slate-600 dark:text-slate-300">{row.logicalConsistency}</td>
                        <td className="py-3 px-4 text-slate-600 dark:text-slate-300">{row.clarity}</td>
                        <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
                          <div>{row.evidenceNote}</div>
                          <div className="text-slate-500 dark:text-slate-400 mt-1">
                            Gaps: {row.missingInformation}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
