import { useEffect, useState } from 'react';
import { RefreshCw, BarChart3 } from 'lucide-react';
import { isRemoteBackendConfigured } from '../lib/apiClient';
import { nexoraApi } from '../lib/nexoraApi';
import { loadCloudUsageSummary } from '../lib/firestoreStore';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from 'recharts';

interface UsageSummary {
  dailyUsed: number;
  dailyLimit: number;
  totalCalls: number;
  totalSuccess: number;
  totalFailed: number;
  totalOutputTokens: number;
  byProvider: {
    provider: string;
    total: number;
    succeeded: number;
    failed: number;
    avgLatencyMs: number;
  }[];
  recentLogs: {
    id: number;
    timestamp: string;
    provider: string;
    modelId: string;
    requestType: string;
    outcome: string;
    latencyMs: number;
    inputTokens: number;
    outputTokens: number;
    errorCode?: string;
  }[];
}

export function UsageView({ userId }: { userId?: string | null }) {
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadUsage = async () => {
    setLoading(true);
    setError(null);
    try {
      if (isRemoteBackendConfigured() || !userId) {
        const remote = await nexoraApi.getUsageSummary();
        setSummary(remote);
      } else {
        const cloud = await loadCloudUsageSummary(userId);
        setSummary(cloud);
      }
    } catch {
      setError('Unable to load usage analytics right now.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadUsage();
  }, [userId]);

  const quotaPct = summary ? Math.min(100, Math.round((summary.dailyUsed / Math.max(1, summary.dailyLimit)) * 100)) : 0;

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div className="space-y-1">
          <p className="text-sm font-medium text-indigo-600 dark:text-indigo-400">
            Usage Analytics
          </p>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            API Consumption, Latency & Limits
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {userId
              ? 'Synced to your account across sessions and devices.'
              : 'Showing calls from the current server session. Sign in with Google to save history.'}
          </p>
        </div>
        <button
          type="button"
          onClick={loadUsage}
          disabled={loading}
          className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh Usage
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 dark:border-red-900/70 bg-red-50 dark:bg-red-950/30 p-4 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {summary && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-2">
              <div className="text-xs text-slate-500 dark:text-slate-400">Daily Quota Used</div>
              <div className="text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">
                {summary.dailyUsed} / {summary.dailyLimit}
              </div>
              <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-indigo-600 dark:bg-indigo-400 transition-all"
                  style={{ width: `${quotaPct}%` }}
                />
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-1">
              <div className="text-xs text-slate-500 dark:text-slate-400">Logged Provider Calls</div>
              <div className="text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">
                {summary.totalCalls}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">Current session</div>
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-1">
              <div className="text-xs text-slate-500 dark:text-slate-400">Succeeded / Failed</div>
              <div className="text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">
                {summary.totalSuccess} / {summary.totalFailed}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">Includes unconfigured skips</div>
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-1">
              <div className="text-xs text-slate-500 dark:text-slate-400">Est. Output Tokens</div>
              <div className="text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">
                {summary.totalOutputTokens.toLocaleString()}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">Approximate (~4 chars/token)</div>
            </div>
          </div>

          {summary.byProvider.length === 0 ? (
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-10 text-center space-y-2">
              <BarChart3 className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
              <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                No provider calls logged yet
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Run a query in AI Arena, Judge & Debate, or Document Intelligence to populate real charts and logs.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <section className="lg:col-span-7 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-4">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Calls by Provider
                </h2>
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={summary.byProvider}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" opacity={0.2} />
                      <XAxis dataKey="provider" tick={{ fontSize: 12 }} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 12 }} />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: 'var(--nx-tooltip-bg)',
                          border: '1px solid var(--nx-tooltip-border)',
                          borderRadius: '0.5rem',
                          color: 'var(--nx-text)',
                          boxShadow: '0 8px 24px rgba(15, 23, 42, 0.14)',
                        }}
                        labelStyle={{ color: 'var(--nx-text)', fontWeight: 600 }}
                        itemStyle={{ color: 'var(--nx-text-muted)' }}
                      />
                      <Bar dataKey="succeeded" name="Succeeded" fill="#4f46e5" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="failed" name="Failed / Unconfigured" fill="#d97706" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </section>

              <section className="lg:col-span-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Average Latency by Provider
                </div>
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                      <th className="py-2.5 px-4">Provider</th>
                      <th className="py-2.5 px-4 text-right">Calls</th>
                      <th className="py-2.5 px-4 text-right">Avg Latency</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {summary.byProvider.map((p) => (
                      <tr key={p.provider}>
                        <td className="py-2.5 px-4 font-medium text-slate-900 dark:text-slate-100">{p.provider}</td>
                        <td className="py-2.5 px-4 text-right tabular-nums">{p.total}</td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                          {p.avgLatencyMs.toLocaleString()} ms
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            </div>
          )}

          {summary.recentLogs.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-50">
                Recent Call Log
              </h2>
              <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 font-semibold">
                      <th className="py-2.5 px-4 whitespace-nowrap">Time</th>
                      <th className="py-2.5 px-4 whitespace-nowrap">Type</th>
                      <th className="py-2.5 px-4 whitespace-nowrap">Model</th>
                      <th className="py-2.5 px-4 whitespace-nowrap">Outcome</th>
                      <th className="py-2.5 px-4 text-right whitespace-nowrap">Latency</th>
                      <th className="py-2.5 px-4 text-right whitespace-nowrap">Tokens (in/out)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {summary.recentLogs.map((log) => (
                      <tr key={log.id}>
                        <td className="py-2.5 px-4 font-mono tabular-nums whitespace-nowrap text-slate-500 dark:text-slate-400">
                          {new Date(log.timestamp).toLocaleTimeString()}
                        </td>
                        <td className="py-2.5 px-4 whitespace-nowrap">{log.requestType}</td>
                        <td className="py-2.5 px-4 font-mono whitespace-nowrap">{log.modelId}</td>
                        <td className="py-2.5 px-4 whitespace-nowrap">
                          {log.outcome}
                          {log.errorCode ? ` (${log.errorCode})` : ''}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                          {log.latencyMs.toLocaleString()} ms
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                          {log.inputTokens} / {log.outputTokens}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
