import { useState } from 'react';
import { Check, Copy, Shield, Server, GitBranch, ArrowRight } from 'lucide-react';
import {
  AI_PROVIDER_INTERFACE_SNIPPET,
  API_ENDPOINTS,
  ARCHITECTURE_LAYERS,
  DEPLOYMENT_TIERS,
  SECURITY_CONTROLS,
  SMART_ROUTER_MATRIX,
} from '../data/architectureData';

export function ArchitectureView() {
  const [copied, setCopied] = useState(false);

  const handleCopyInterface = async () => {
    try {
      await navigator.clipboard.writeText(AI_PROVIDER_INTERFACE_SNIPPET);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="space-y-12">
      {/* Intro summary */}
      <section className="space-y-4">
        <div className="max-w-3xl space-y-3">
          <p className="text-sm font-medium text-indigo-600 dark:text-indigo-400">
            Phase 1 Deliverable · System Architecture
          </p>
          <h1 className="text-3xl sm:text-4xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            One Question. Multiple Minds. Better Decisions.
          </h1>
          <p className="text-base leading-relaxed text-slate-600 dark:text-slate-300">
            NEXORA AI is engineered as a modular, layered SaaS platform pairing a React TypeScript client with a Java 21 Spring Boot 3 REST API, normalized MySQL 8 persistence via Flyway, and pluggable official AI provider adapters.
          </p>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 pt-2">
          {[
            { label: 'Normalized Tables', value: '17' },
            { label: 'Provider Adapters', value: '3 + 2 Stubs' },
            { label: 'Primary SaaS Screens', value: '10' },
            { label: 'Execution Phases', value: '8' },
          ].map((stat) => (
            <div
              key={stat.label}
              className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4"
            >
              <div className="text-2xl font-semibold text-slate-900 dark:text-slate-50 tabular-nums">
                {stat.value}
              </div>
              <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">{stat.label}</div>
            </div>
          ))}
        </div>
      </section>

      {/* Layered architecture flow */}
      <section className="space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
          <div>
            <h2 className="text-xl font-semibold text-slate-900 dark:text-slate-50">
              01. Five-Layer Application Architecture
            </h2>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
              Strict separation from client UI down to provider adapters and relational storage.
            </p>
          </div>
          <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            Stateless API · Virtual Threads
          </span>
        </div>

        <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70">
          {ARCHITECTURE_LAYERS.map((layer) => (
            <div key={layer.step} className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
              <div className="lg:col-span-4 space-y-1">
                <div className="flex items-baseline gap-2.5">
                  <span className="font-mono text-xs text-indigo-600 dark:text-indigo-400 tabular-nums">
                    {layer.step}
                  </span>
                  <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    {layer.title}
                  </h3>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">{layer.technology}</p>
              </div>
              <ul className="lg:col-span-8 space-y-1.5 text-sm text-slate-600 dark:text-slate-300">
                {layer.responsibilities.map((item) => (
                  <li key={item} className="flex items-start gap-2">
                    <ArrowRight className="w-3.5 h-3.5 mt-1 shrink-0 text-slate-400 dark:text-slate-500" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>

      {/* AIProvider Contract + Judge/Debate Pipeline */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-stretch">
        <div className="xl:col-span-7 flex flex-col rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 overflow-hidden">
          <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-50">
                02. Unified AIProvider Interface
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                GeminiProvider · GroqProvider · OllamaProvider · Future OpenAI & Anthropic adapters
              </p>
            </div>
            <button
              type="button"
              onClick={handleCopyInterface}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copied' : 'Copy Java'}
            </button>
          </div>
          <pre className="p-5 text-xs sm:text-[13px] leading-relaxed font-mono overflow-x-auto bg-slate-950 text-slate-100 flex-1">
            <code>{AI_PROVIDER_INTERFACE_SNIPPET}</code>
          </pre>
        </div>

        <div className="xl:col-span-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 flex flex-col justify-between gap-5">
          <div>
            <div className="flex items-center gap-2 text-slate-900 dark:text-slate-50">
              <GitBranch className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <h2 className="text-base font-semibold">AI Judge & Bounded Debate Workflow</h2>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Designed to surface disagreements transparently rather than fabricate consensus.
            </p>
            <ol className="mt-4 space-y-3 text-sm text-slate-700 dark:text-slate-300">
              {[
                { n: '1', t: 'Parallel Initial Responses', d: 'ModelRouter fans out with per-provider timeouts and captures partial successes.' },
                { n: '2', t: 'Disagreement Detection', d: 'Flags contradictions, scope gaps, and unsupported claims with severity.' },
                { n: '3', t: 'Limited Rebuttal Round', d: 'Optional 1-round critique capped strictly by user daily quota.' },
                { n: '4', t: 'Independent AI Judge', d: 'Separate configurable model synthesizes an answer while preserving open conflicts and uncertainty notes.' },
              ].map((s) => (
                <li key={s.n} className="flex items-start gap-3">
                  <span className="w-6 h-6 rounded-md bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-mono text-xs font-semibold flex items-center justify-center shrink-0 mt-0.5 tabular-nums">
                    {s.n}
                  </span>
                  <div>
                    <div className="font-medium text-slate-900 dark:text-slate-100">{s.t}</div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{s.d}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
          <p className="text-xs text-amber-700 dark:text-amber-300 border-t border-slate-200 dark:border-slate-800 pt-3">
            Transparency rule: AI-generated rubric evaluations assist review and never claim to prove factual correctness.
          </p>
        </div>
      </section>

      {/* Smart Model Router Matrix */}
      <section className="space-y-4">
        <div className="border-b border-slate-200 dark:border-slate-800 pb-3">
          <h2 className="text-xl font-semibold text-slate-900 dark:text-slate-50">
            03. Smart Model Router Task Matrix
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Routes based on configured capability, availability, latency, and usage caps—never invented benchmark rankings.
          </p>
        </div>
        <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-500 dark:text-slate-400">
                <th className="py-3 px-4 whitespace-nowrap">Task Type</th>
                <th className="py-3 px-4">Routing Signals</th>
                <th className="py-3 px-4">Selection Strategy</th>
                <th className="py-3 px-4">Failure Handling</th>
                <th className="py-3 px-4">Quota Guard</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {SMART_ROUTER_MATRIX.map((row) => (
                <tr key={row.task} className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors">
                  <td className="py-3 px-4 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {row.task}
                  </td>
                  <td className="py-3 px-4 text-slate-600 dark:text-slate-300">{row.primaryFactors}</td>
                  <td className="py-3 px-4 text-slate-600 dark:text-slate-300">{row.defaultStrategy}</td>
                  <td className="py-3 px-4 text-slate-600 dark:text-slate-300">{row.fallbackBehavior}</td>
                  <td className="py-3 px-4 text-slate-600 dark:text-slate-300">{row.quotaGuard}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Security & REST API */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <div className="xl:col-span-7 space-y-4">
          <div className="flex items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
            <Shield className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            <h2 className="text-xl font-semibold text-slate-900 dark:text-slate-50">
              04. Security Architecture Controls
            </h2>
          </div>
          <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-4 whitespace-nowrap">Domain</th>
                  <th className="py-2.5 px-4">Control</th>
                  <th className="py-2.5 px-4">Risk Mitigated</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {SECURITY_CONTROLS.map((sec) => (
                  <tr key={sec.area}>
                    <td className="py-2.5 px-4 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {sec.area}
                    </td>
                    <td className="py-2.5 px-4 text-slate-700 dark:text-slate-300">{sec.control}</td>
                    <td className="py-2.5 px-4 text-slate-500 dark:text-slate-400">{sec.mitigation}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="xl:col-span-5 space-y-4">
          <div className="flex items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
            <Server className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            <h2 className="text-xl font-semibold text-slate-900 dark:text-slate-50">
              05. Core REST API Contract
            </h2>
          </div>
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 divide-y divide-slate-200 dark:divide-slate-800">
            {API_ENDPOINTS.map((group) => (
              <div key={group.domain} className="p-4 space-y-2.5">
                <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  {group.domain}
                </h3>
                <ul className="space-y-2">
                  {group.endpoints.map((ep) => (
                    <li key={`${ep.method}-${ep.path}`} className="text-xs space-y-0.5">
                      <div className="flex items-center gap-2 font-mono">
                        <span className="font-semibold text-indigo-600 dark:text-indigo-400 w-10 shrink-0">
                          {ep.method}
                        </span>
                        <span className="text-slate-800 dark:text-slate-200 truncate">{ep.path}</span>
                      </div>
                      <div className="pl-12 text-slate-500 dark:text-slate-400">{ep.summary}</div>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Free-First Deployment */}
      <section className="space-y-4">
        <div className="border-b border-slate-200 dark:border-slate-800 pb-3">
          <h2 className="text-xl font-semibold text-slate-900 dark:text-slate-50">
            06. Free-First Deployment Topology
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Designed for minimal initial hosting cost without storing MySQL on ephemeral disks or assuming free tiers are permanent.
          </p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {DEPLOYMENT_TIERS.map((tier) => (
            <div
              key={tier.layer}
              className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-2"
            >
              <div className="text-xs font-medium text-indigo-600 dark:text-indigo-400">{tier.layer}</div>
              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">{tier.target}</div>
              <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">{tier.notes}</p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
