import { AlertTriangle, CheckCircle2, XCircle, Monitor, Tablet, Smartphone } from 'lucide-react';
import { SAAS_PAGE_SPECS } from '../data/folderAndRoadmapData';

interface DesignSystemViewProps {
  isDark: boolean;
  onToggleTheme: () => void;
}

const COLOR_TOKENS = [
  { name: 'Primary Indigo', hex: '#4F46E5', role: 'Primary actions, active tabs, focus rings', swatch: 'bg-indigo-600' },
  { name: 'Secondary Blue', hex: '#2563EB', role: 'Comparison highlights & chart series', swatch: 'bg-blue-600' },
  { name: 'Light Canvas', hex: '#F8FAFC', role: 'Light mode background (60% budget)', swatch: 'bg-slate-50 border border-slate-300' },
  { name: 'Deep Navy Dark', hex: '#0B1120', role: 'Dark mode background (60% budget)', swatch: 'bg-[#0B1120] border border-slate-700' },
  { name: 'Semantic Success', hex: '#16A34A', role: 'Healthy provider / completed request', swatch: 'bg-emerald-600' },
  { name: 'Semantic Warning', hex: '#D97706', role: 'Approaching quota / disagreement alert', swatch: 'bg-amber-600' },
  { name: 'Semantic Error', hex: '#DC2626', role: 'Provider outage / validation failure', swatch: 'bg-red-600' },
];

export function DesignSystemView({ isDark, onToggleTheme }: DesignSystemViewProps) {
  return (
    <div className="space-y-10">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div className="space-y-1.5">
          <p className="text-sm font-medium text-indigo-600 dark:text-indigo-400">
            Phase 1 Deliverable · UI Design System
          </p>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            Visual Language & 10-Page Responsive Spec
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Minimal SaaS hierarchy built on Plus Jakarta Sans, DM Sans, and JetBrains Mono with full Light and Deep Navy Dark modes.
          </p>
        </div>
        <button
          type="button"
          onClick={onToggleTheme}
          className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          Preview {isDark ? 'Light Mode' : 'Dark Mode'}
        </button>
      </div>

      {/* Color Tokens */}
      <section className="space-y-4">
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-50">
          01. Color System (60-30-10 Allocation)
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {COLOR_TOKENS.map((token) => (
            <div
              key={token.name}
              className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 overflow-hidden"
            >
              <div className={`h-16 ${token.swatch}`} />
              <div className="p-3.5 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">{token.name}</span>
                  <span className="font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">{token.hex}</span>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">{token.role}</p>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Typography & Accessible Status */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-6 space-y-5">
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-50">
            02. Typography Pairing
          </h2>
          <div className="space-y-4 divide-y divide-slate-200 dark:divide-slate-800">
            <div className="pt-1">
              <div className="text-xs text-slate-500 dark:text-slate-400 mb-1">Display · Plus Jakarta Sans · 600–700</div>
              <div className="text-2xl font-semibold text-slate-900 dark:text-slate-50" style={{ fontFamily: 'var(--font-display)' }}>
                Compare reasoning side by side.
              </div>
            </div>
            <div className="pt-4">
              <div className="text-xs text-slate-500 dark:text-slate-400 mb-1">Body · DM Sans · 400–500 · 15–16px</div>
              <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                Readable, calm line heights tailored for comparing multi-paragraph model responses, disagreement explanations, and document citations without visual fatigue.
              </p>
            </div>
            <div className="pt-4">
              <div className="text-xs text-slate-500 dark:text-slate-400 mb-1">Code & Metrics · JetBrains Mono · tabular-nums</div>
              <div className="font-mono text-sm text-slate-900 dark:text-slate-100 tabular-nums">
                1,248 ms · 642 in / 318 out tokens · $0.000412 est.
              </div>
            </div>
          </div>
        </div>

        <div className="lg:col-span-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-6 space-y-5">
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-50">
            03. Semantic States & Breakpoints
          </h2>
          <div className="space-y-3 text-sm">
            <div className="flex items-center gap-2.5 text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>Healthy · Provider reachable</span>
            </div>
            <div className="flex items-center gap-2.5 text-amber-700 dark:text-amber-400">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>Warning · 85% daily quota consumed</span>
            </div>
            <div className="flex items-center gap-2.5 text-red-700 dark:text-red-400">
              <XCircle className="w-4 h-4 shrink-0" />
              <span>Unavailable · Timeout after 25s (partial results returned)</span>
            </div>
          </div>

          <div className="border-t border-slate-200 dark:border-slate-800 pt-4 grid grid-cols-3 gap-3 text-xs text-slate-600 dark:text-slate-300">
            <div className="space-y-1">
              <Monitor className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <div className="font-medium text-slate-900 dark:text-slate-100">Desktop</div>
              <div className="tabular-nums text-slate-500 dark:text-slate-400">≥ 1024px</div>
            </div>
            <div className="space-y-1">
              <Tablet className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <div className="font-medium text-slate-900 dark:text-slate-100">Tablet</div>
              <div className="tabular-nums text-slate-500 dark:text-slate-400">768px</div>
            </div>
            <div className="space-y-1">
              <Smartphone className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <div className="font-medium text-slate-900 dark:text-slate-100">Mobile</div>
              <div className="tabular-nums text-slate-500 dark:text-slate-400">360–390px</div>
            </div>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Every state pairs color with an explicit icon and label for color-blind accessibility. Minimum mobile touch target is 44px.
          </p>
        </div>
      </section>

      {/* 10 SaaS Pages Specification */}
      <section className="space-y-4">
        <div className="border-b border-slate-200 dark:border-slate-800 pb-3">
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-50">
            04. All 10 SaaS Screens & Mobile Behavior
          </h2>
        </div>
        <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-500 dark:text-slate-400">
                <th className="py-3 px-4 w-12">#</th>
                <th className="py-3 px-4 whitespace-nowrap">Page</th>
                <th className="py-3 px-4 whitespace-nowrap">Route</th>
                <th className="py-3 px-4">Key Components</th>
                <th className="py-3 px-4">Mobile Layout Strategy</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {SAAS_PAGE_SPECS.map((page) => (
                <tr key={page.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="py-3 px-4 font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">{page.id}</td>
                  <td className="py-3 px-4 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {page.name}
                  </td>
                  <td className="py-3 px-4 font-mono text-xs text-indigo-600 dark:text-indigo-400 whitespace-nowrap">
                    {page.route}
                  </td>
                  <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300">
                    {page.keyElements.join(' · ')}
                  </td>
                  <td className="py-3 px-4 text-xs text-slate-500 dark:text-slate-400">{page.mobileBehavior}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
