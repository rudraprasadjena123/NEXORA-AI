import { useMemo, useState } from 'react';
import { Download, Pin, Search, Trash2, Edit3, Check, X, FolderOpen } from 'lucide-react';
import type { ProviderResponse } from './ArenaView';
import type { DebateRunResult, JudgeEvaluationResult } from './ComparisonView';
import type { PlanTier } from '../lib/plans';

export interface SavedConversation {
  id: string;
  title: string;
  mode: 'ARENA' | 'JUDGE' | 'DEBATE' | 'DOCUMENT_QA' | 'MULTI_AGENT';
  question: string;
  responses: ProviderResponse[];
  evaluation?: JudgeEvaluationResult | null;
  debate?: DebateRunResult | null;
  documentAnswer?: string;
  pinned: boolean;
  createdAt: string;
}

interface HistoryViewProps {
  conversations: SavedConversation[];
  syncLabel?: string;
  planTier?: PlanTier;
  onOpenUpgrade?: () => void;
  onRename: (id: string, title: string) => void;
  onTogglePin: (id: string) => void;
  onDelete: (id: string) => void;
  onOpenConversation: (conv: SavedConversation) => void;
}

export function HistoryView({
  conversations,
  syncLabel = 'Stored locally in your browser preview (zero API keys stored).',
  planTier = 'FREE',
  onOpenUpgrade,
  onRename,
  onTogglePin,
  onDelete,
  onOpenConversation,
}: HistoryViewProps) {
  const [search, setSearch] = useState('');
  const [modeFilter, setModeFilter] = useState<'ALL' | SavedConversation['mode']>('ALL');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...conversations]
      .filter((c) => {
        const modeOk = modeFilter === 'ALL' || c.mode === modeFilter;
        const textOk =
          !q || c.title.toLowerCase().includes(q) || c.question.toLowerCase().includes(q);
        return modeOk && textOk;
      })
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt.localeCompare(a.createdAt));
  }, [conversations, search, modeFilter]);

  const exportMarkdown = (conv: SavedConversation) => {
    const lines = [
      `# ${conv.title}`,
      `Mode: ${conv.mode} · Saved: ${new Date(conv.createdAt).toLocaleString()}`,
      '',
      `## Prompt`,
      conv.question,
      '',
    ];
    if (conv.documentAnswer) {
      lines.push('## Document Analysis', conv.documentAnswer, '');
    }
    for (const r of conv.responses) {
      lines.push(`## ${r.modelDisplayName} (${r.status})`, r.text || r.errorMessage || '', '');
    }
    if (conv.evaluation || conv.debate?.verdict) {
      const ev = conv.debate?.verdict ?? conv.evaluation!;
      lines.push('## Consolidated Answer', ev.consolidatedAnswer, '', '## Uncertainty Notes', ev.uncertaintyNotes, '');
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${conv.title.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || 'conversation'}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportJson = (conv: SavedConversation) => {
    if (planTier !== 'PRO') {
      onOpenUpgrade?.();
      return;
    }
    const blob = new Blob([JSON.stringify(conv, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${conv.title.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || 'conversation'}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-8">
      <div className="border-b border-slate-200 dark:border-slate-800 pb-4 space-y-1">
        <p className="text-sm font-medium text-indigo-600 dark:text-indigo-400">
          Phase 6 Live · Conversation History
        </p>
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
          Saved Sessions & Exports
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Search, pin favorites, rename, export to Markdown, or reopen past Arena, Judge, Debate, and Document Q&A runs. {syncLabel}
        </p>
      </div>

      {/* Search & Mode Filter */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-center gap-1 flex-wrap p-1 rounded-lg bg-slate-200/70 dark:bg-slate-800/80">
          {(['ALL', 'MULTI_AGENT', 'ARENA', 'JUDGE', 'DEBATE', 'DOCUMENT_QA'] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setModeFilter(m)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                modeFilter === m
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {m === 'ALL' ? 'All' : m.replace('_', ' ')}
            </button>
          ))}
        </div>

        <div className="relative w-full md:w-64">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search saved threads..."
            className="w-full pl-8 pr-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
          />
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-10 text-center space-y-2">
          <FolderOpen className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
          <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
            No matching conversations yet
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Run a query in AI Arena or Document Intelligence to automatically save it here.
          </p>
        </div>
      ) : (
        <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70">
          {filtered.map((conv) => (
            <div key={conv.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="min-w-0 flex-1 space-y-1">
                {editingId === conv.id ? (
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={draftTitle}
                      onChange={(e) => setDraftTitle(e.target.value)}
                      className="flex-1 max-w-sm px-2.5 py-1 text-sm rounded border border-indigo-400 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                      autoFocus
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (draftTitle.trim()) onRename(conv.id, draftTitle.trim());
                        setEditingId(null);
                      }}
                      className="p-1.5 rounded text-emerald-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      aria-label="Save title"
                    >
                      <Check className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      className="p-1.5 rounded text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      aria-label="Cancel rename"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => onOpenConversation(conv)}
                    className="text-left text-sm font-semibold text-slate-900 dark:text-slate-100 hover:text-indigo-600 dark:hover:text-indigo-400 truncate block max-w-full cursor-pointer"
                  >
                    {conv.pinned ? '★ ' : ''}
                    {conv.title}
                  </button>
                )}
                <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                  {conv.mode.replace('_', ' ')} · {new Date(conv.createdAt).toLocaleString()} · {conv.responses.length} model response{conv.responses.length === 1 ? '' : 's'}
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => onTogglePin(conv.id)}
                  className={`p-2 rounded-md border text-xs cursor-pointer ${
                    conv.pinned
                      ? 'border-indigo-400 text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-950/40'
                      : 'border-slate-200 dark:border-slate-700 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                  aria-label="Toggle favorite"
                >
                  <Pin className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingId(conv.id);
                    setDraftTitle(conv.title);
                  }}
                  className="p-2 rounded-md border border-slate-200 dark:border-slate-700 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  aria-label="Rename conversation"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => exportMarkdown(conv)}
                  className="p-2 rounded-md border border-slate-200 dark:border-slate-700 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  aria-label="Export Markdown"
                  title="Export Markdown"
                >
                  <Download className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => exportJson(conv)}
                  className={`px-2 py-1.5 rounded-md border text-[11px] font-mono cursor-pointer ${
                    planTier === 'PRO'
                      ? 'border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40'
                      : 'border-slate-200 dark:border-slate-700 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                  aria-label="Export JSON"
                  title={planTier === 'PRO' ? 'Export JSON' : 'JSON export requires Pro (₹20/month)'}
                >
                  JSON
                </button>
                <button
                  type="button"
                  onClick={() => onDelete(conv.id)}
                  className="p-2 rounded-md border border-slate-200 dark:border-slate-700 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                  aria-label="Delete conversation"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
