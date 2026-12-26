import { useState } from 'react';
import { CheckCircle2, Clock, Circle, AlertCircle } from 'lucide-react';
import { DEVELOPMENT_PHASES } from '../data/folderAndRoadmapData';

export function RoadmapView() {
  const [selectedPhase, setSelectedPhase] = useState(DEVELOPMENT_PHASES[0].phase);
  const current = DEVELOPMENT_PHASES.find((p) => p.phase === selectedPhase) ?? DEVELOPMENT_PHASES[0];

  return (
    <div className="space-y-8">
      <div className="border-b border-slate-200 dark:border-slate-800 pb-4 space-y-1.5">
        <p className="text-sm font-medium text-indigo-600 dark:text-indigo-400">
          Phase 1 Deliverable · Phased Delivery Plan
        </p>
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
          8-Phase Execution Roadmap
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Each phase delivers working artifacts, explicit test cases, and common pitfall guidance—awaiting your approval before advancing.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 divide-y divide-slate-200 dark:divide-slate-800 overflow-hidden">
          {DEVELOPMENT_PHASES.map((phase) => {
            const active = phase.phase === selectedPhase;
            return (
              <button
                key={phase.phase}
                type="button"
                onClick={() => setSelectedPhase(phase.phase)}
                className={`w-full text-left p-4 transition-colors flex items-start gap-3 cursor-pointer ${
                  active
                    ? 'bg-indigo-50/80 dark:bg-indigo-950/40'
                    : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                }`}
              >
                {phase.status === 'Completed' || phase.status === 'Current Phase' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 mt-0.5 shrink-0" />
                ) : phase.status === 'Awaiting Approval' ? (
                  <Clock className="w-4 h-4 text-amber-600 dark:text-amber-400 mt-0.5 shrink-0" />
                ) : (
                  <Circle className="w-4 h-4 text-slate-300 dark:text-slate-600 mt-0.5 shrink-0" />
                )}
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-mono font-semibold text-indigo-600 dark:text-indigo-400">
                      {phase.phase}
                    </span>
                    <span className="text-slate-400">·</span>
                    <span className="text-slate-500 dark:text-slate-400">{phase.status}</span>
                  </div>
                  <div className="text-sm font-medium text-slate-900 dark:text-slate-100 mt-0.5">
                    {phase.title}
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        <div className="lg:col-span-7 space-y-5">
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-6 space-y-6">
            <div className="space-y-1 border-b border-slate-200 dark:border-slate-800 pb-4">
              <div className="text-xs font-mono text-indigo-600 dark:text-indigo-400">
                {current.phase} · {current.status}
              </div>
              <h2 className="text-xl font-semibold text-slate-900 dark:text-slate-50">
                {current.title}
              </h2>
            </div>

            <div className="space-y-2.5">
              <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                Key Deliverables
              </h3>
              <ul className="space-y-2 text-sm text-slate-700 dark:text-slate-300">
                {current.deliverables.map((d) => (
                  <li key={d} className="flex items-start gap-2.5">
                    <CheckCircle2 className="w-4 h-4 text-indigo-600 dark:text-indigo-400 mt-0.5 shrink-0" />
                    <span>{d}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="space-y-2.5">
              <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                Verification Test Cases
              </h3>
              <ul className="space-y-2 text-sm text-slate-700 dark:text-slate-300">
                {current.testCases.map((t) => (
                  <li key={t} className="flex items-start gap-2.5">
                    <span className="font-mono text-xs text-slate-400 mt-0.5 shrink-0">→</span>
                    <span>{t}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="space-y-2.5 border-t border-slate-200 dark:border-slate-800 pt-4">
              <h3 className="text-xs font-semibold text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
                <AlertCircle className="w-3.5 h-3.5" />
                Common Pitfalls to Prevent
              </h3>
              <ul className="space-y-1.5 text-xs text-slate-600 dark:text-slate-400">
                {current.commonErrors.map((e) => (
                  <li key={e}>· {e}</li>
                ))}
              </ul>
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 text-sm text-slate-600 dark:text-slate-300 space-y-1.5">
            <div className="font-semibold text-slate-900 dark:text-slate-100">
              Runtime Environment Note for Phase 2
            </div>
            <p className="text-xs leading-relaxed">
              This interactive preview environment executes React, Vite, and Node/Express directly. For Phase 2, reply with your preference: generate the full <strong>Java 21 / Spring Boot 3 + MySQL 8 Flyway</strong> source blueprint, or build a <strong>live runnable workspace</strong> here alongside those specs using Gemini, Groq, and Ollama adapters.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
