import { ArrowRight, Database, FileText, GitCompare, Server, SlidersHorizontal } from 'lucide-react';

interface DashboardViewProps {
  userName: string;
  onNavigate: (section: 'phase2' | 'schema' | 'architecture' | 'design' | 'roadmap') => void;
}

const PROVIDER_SLOTS = [
  { name: 'Google Gemini', state: 'Awaiting Phase 4 adapter', note: 'Gemini 2.5 Flash & Pro mapped in Flyway V2' },
  { name: 'Groq Cloud', state: 'Awaiting Phase 4 adapter', note: 'Llama 3.3 70B Versatile mapped in Flyway V2' },
  { name: 'Ollama Local', state: 'Awaiting Phase 4 adapter', note: 'Local endpoint http://localhost:11434' },
];

export function DashboardView({ userName, onNavigate }: DashboardViewProps) {
  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-5">
        <div className="space-y-1">
          <p className="text-sm font-medium text-indigo-600 dark:text-indigo-400">
            Phase 3 Preview · Main Dashboard
          </p>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            Welcome back, {userName}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            One Question. Multiple Minds. Better Decisions. Provider connections and live AI Arena calls activate in Phase 4.
          </p>
        </div>
        <button
          type="button"
          onClick={() => onNavigate('phase2')}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          Inspect Backend APIs
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Summary metrics (honest unconfigured initial values — zero fabricated activity) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: 'Daily Request Limit', value: '0 / 50', meta: 'FREE tier default' },
          { label: 'Saved Conversations', value: '0', meta: 'Empty workspace' },
          { label: 'Uploaded Documents', value: '0', meta: 'Activates in Phase 6' },
          { label: 'Active AI Providers', value: '0 / 3', meta: 'Activates in Phase 4' },
        ].map((card) => (
          <div
            key={card.label}
            className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-1"
          >
            <div className="text-xs text-slate-500 dark:text-slate-400">{card.label}</div>
            <div className="text-2xl font-semibold text-slate-900 dark:text-slate-50 tabular-nums">
              {card.value}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">{card.meta}</div>
          </div>
        ))}
      </div>

      {/* Quick Actions */}
      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Quick Actions</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[
            { title: 'Review Phase 2 Backend', desc: 'Flyway SQL, JWT auth, and Spring Boot APIs', icon: Server, target: 'phase2' as const },
            { title: 'Explore 17-Table Schema', desc: 'Interactive ER map and downloadable SQL DDL', icon: Database, target: 'schema' as const },
            { title: 'Smart Router Spec', desc: 'Task routing matrix & failure policies', icon: GitCompare, target: 'architecture' as const },
            { title: 'UI Design System', desc: 'Color tokens, type scale & 10-page spec', icon: SlidersHorizontal, target: 'design' as const },
          ].map((action) => {
            const Icon = action.icon;
            return (
              <button
                key={action.title}
                type="button"
                onClick={() => onNavigate(action.target)}
                className="text-left rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 hover:border-indigo-400 dark:hover:border-indigo-500 p-4 space-y-2 transition-colors cursor-pointer"
              >
                <Icon className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">{action.title}</div>
                <p className="text-xs text-slate-500 dark:text-slate-400">{action.desc}</p>
              </button>
            );
          })}
        </div>
      </section>

      {/* Two-column workspace body: Recent Conversations Empty State + Provider Readiness */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-7 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-6 flex flex-col justify-between gap-4">
          <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Recent Conversations
            </h2>
            <span className="text-xs text-slate-500 dark:text-slate-400">0 threads</span>
          </div>
          <div className="py-10 text-center space-y-2">
            <FileText className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
            <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
              No saved comparisons yet
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
              Once Gemini, Groq, and Ollama adapters are wired in Phase 4, your side-by-side AI Arena threads will appear here.
            </p>
          </div>
        </section>

        <section className="lg:col-span-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-6 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Provider Availability
            </h2>
            <span className="text-xs text-slate-500 dark:text-slate-400">Phase 4</span>
          </div>
          <ul className="divide-y divide-slate-200 dark:divide-slate-800">
            {PROVIDER_SLOTS.map((p) => (
              <li key={p.name} className="py-3 first:pt-0 last:pb-0 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium text-slate-900 dark:text-slate-100">{p.name}</span>
                  <span className="text-xs text-slate-500 dark:text-slate-400">{p.state}</span>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">{p.note}</p>
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={() => onNavigate('roadmap')}
            className="w-full py-2 px-3 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            View Phase 4 Plan
          </button>
        </section>
      </div>
    </div>
  );
}
