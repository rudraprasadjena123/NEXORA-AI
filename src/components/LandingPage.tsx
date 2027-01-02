import { useState } from 'react';
import {
  ArrowRight,
  ChevronDown,
  FileText,
  GitCompare,
  MessageSquareText,
  Moon,
  Scale,
  Shield,
  SlidersHorizontal,
  Sun,
} from 'lucide-react';

interface LandingPageProps {
  isDark: boolean;
  onToggleTheme: () => void;
  onNavigateAuth: (mode: 'login' | 'register') => void;
  onOpenWorkspace: () => void;
}

const PROVIDERS = [
  {
    name: 'Google Gemini',
    status: 'Live Free Tier',
    detail: 'Official Gemini API for fast multi-model streaming, reasoning, coding, and document Q&A.',
  },
  {
    name: 'Groq Cloud',
    status: 'Live Free Tier',
    detail: 'Ultra-fast inference for GPT-OSS 120B, GPT-OSS 20B, and Qwen 3.8 27B in parallel.',
  },
  {
    name: 'OpenRouter (:free)',
    status: 'Live Free Tier',
    detail: 'Access free auto-routed open-weight models including Nemotron 3 Ultra and Lightning.',
  },
];

const HOW_IT_WORKS = [
  { step: '01', title: 'Select models for your task', detail: 'Choose individual models or let the Smart Model Router pick eligible active providers by capability and quota.' },
  { step: '02', title: 'Ask once, fan out in parallel', detail: 'Send one prompt simultaneously with explicit timeouts, transient retry handling, and partial result preservation.' },
  { step: '03', title: 'Surface disagreements clearly', detail: 'Review structured contradictions, scope gaps, and unsupported claims instead of hiding uncertainty.' },
  { step: '04', title: 'Synthesize and keep control', detail: 'Run a separate judge model or bounded 1-round debate, save threads, and track usage against daily caps.' },
];

const PRICING_TIERS = [
  {
    name: 'Free',
    audience: 'For everyday exploration & quick comparisons',
    price: '₹0',
    cadence: 'forever free',
    cta: 'Start Free',
    limits: [
      { label: 'Daily AI requests', value: '20 / day' },
      { label: 'Arena models per query', value: 'Up to 2 models' },
      { label: 'Multi-Agent teams', value: '2 agents (Parallel & Seq)' },
      { label: 'Debate rebuttal rounds', value: '1 round max' },
      { label: 'Document & audio upload', value: '5 MB / file' },
      { label: 'Audio TTS (single speaker)', value: '5 clips / day (400 chars)' },
      { label: 'Audio transcription', value: '3 clips / day' },
      { label: 'Vision image analysis', value: '5 / day' },
      { label: 'History export', value: 'Markdown only' },
    ],
  },
  {
    name: 'Pro',
    audience: 'Full multi-agent, voice & vision power',
    price: '₹20',
    cadence: 'per month (INR)',
    cta: 'Get Pro for ₹20/mo',
    highlighted: true,
    limits: [
      { label: 'Daily AI requests', value: '500 / day' },
      { label: 'Arena models per query', value: 'Up to 4 models' },
      { label: 'Multi-Agent teams', value: '2, 4, 6 & 8 (all 5 modes)' },
      { label: 'Debate rebuttal rounds', value: 'Up to 2 rounds' },
      { label: 'Document & audio upload', value: '10 MB / file' },
      { label: 'Audio TTS + Dual-Speaker', value: '100 clips / day (4,000 chars)' },
      { label: 'Audio transcription', value: '50 clips / day' },
      { label: 'Vision image analysis', value: '50 / day (Gemini Helium)' },
      { label: 'History export', value: 'Markdown & JSON' },
    ],
  },
];

const FAQS = [
  {
    q: 'Does NEXORA AI prove which model is factually correct?',
    a: 'No. Evaluation rubrics and AI Judge reports highlight similarities, contradictions, missing evidence, and uncertainty. They help you inspect answers faster—never treat an AI score as proof of truth.',
  },
  {
    q: 'Are third-party AI APIs unlimited on the free tier?',
    a: 'No. Official free tiers from providers like Google Gemini and Groq enforce strict requests-per-minute and daily token limits. NEXORA AI tracks usage and blocks calls before exceeding configured limits.',
  },
  {
    q: 'How are my provider API keys stored?',
    a: 'Keys are encrypted server-side with AES-256-GCM using a unique random initialization vector and an environment-supplied master key. Plaintext keys never reach MySQL tables or browser storage.',
  },
  {
    q: 'What happens if one AI provider times out or hits a rate limit?',
    a: 'The ModelRouter preserves partial results from healthy providers, records the sanitized failure code in usage_logs, and shows which provider failed so you can retry cleanly.',
  },
];

export function LandingPage({
  isDark,
  onToggleTheme,
  onNavigateAuth,
  onOpenWorkspace,
}: LandingPageProps) {
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  return (
    <div className="min-h-screen bg-slate-100/80 dark:bg-[#090e1a] text-slate-900 dark:text-slate-100">
      {/* Strict 3-zone Top Bar */}
      <header className="sticky top-0 z-40 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-[#0d1424]/95 backdrop-blur-sm shadow-[0_1px_2px_rgba(15,23,42,0.04)] dark:shadow-none">
        <div className="max-w-6xl mx-auto h-16 px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-8">
          <a
            href="#hero"
            className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-50 whitespace-nowrap shrink-0"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            NEXORA AI
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-300" aria-label="Primary navigation">
            <a href="#capabilities" className="hover:text-slate-900 dark:hover:text-slate-50 transition-colors whitespace-nowrap shrink-0">
              Capabilities
            </a>
            <a href="#providers" className="hover:text-slate-900 dark:hover:text-slate-50 transition-colors whitespace-nowrap shrink-0">
              Providers
            </a>
            <a href="#pricing" className="hover:text-slate-900 dark:hover:text-slate-50 transition-colors whitespace-nowrap shrink-0">
              Pricing
            </a>
            <a href="#faq" className="hover:text-slate-900 dark:hover:text-slate-50 transition-colors whitespace-nowrap shrink-0">
              FAQ
            </a>
          </nav>

          <button
            type="button"
            onClick={() => onNavigateAuth('login')}
            className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Sign In
          </button>
        </div>
      </header>

      <main>
        {/* Hero Section */}
        <section id="hero" className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 pt-14 pb-16 sm:pt-20 sm:pb-24">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
            <div className="lg:col-span-6 space-y-6">
              <p className="text-sm font-medium text-indigo-600 dark:text-indigo-400">
                Multi-Model AI Intelligence Platform
              </p>
              <h1 className="text-4xl sm:text-5xl font-semibold tracking-tight leading-[1.12] text-slate-900 dark:text-slate-50">
                One Question. Multiple Minds. Better Decisions.
              </h1>
              <p className="text-base leading-relaxed text-slate-600 dark:text-slate-300 max-w-xl">
                Send one prompt to Google Gemini, Groq, and OpenRouter models simultaneously. Stream responses side by side, spot disagreements clearly, and sync your history securely across devices.
              </p>
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => onNavigateAuth('register')}
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Create Account
                  <ArrowRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={onOpenWorkspace}
                  className="px-5 py-2.5 text-sm font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Open Dashboard
                </button>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Official APIs only · Encrypted BYOK storage · Light and deep navy dark modes
              </p>
            </div>

            {/* Clean architectural wireframe preview (explicitly labeled as layout illustration) */}
            <div className="lg:col-span-6">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-[0_8px_30px_rgba(15,23,42,0.06)] dark:shadow-none overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                  <span className="font-medium text-slate-700 dark:text-slate-200">Arena Workspace Overview</span>
                  <span>Parallel Streaming</span>
                </div>
                <div className="p-4 space-y-3">
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 px-3.5 py-2.5 text-xs text-slate-600 dark:text-slate-300">
                    Compare trade-offs between PostgreSQL and MySQL 8 for a multi-tenant SaaS schema.
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3.5 space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-slate-900 dark:text-slate-100">Gemini 3.5 Flash Lite</span>
                        <span className="font-mono text-emerald-600 dark:text-emerald-400">Live</span>
                      </div>
                      <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                        Streams tokens live alongside latency, token estimates, copy, and retry controls.
                      </p>
                    </div>
                    <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3.5 space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-slate-900 dark:text-slate-100">GPT-OSS 120B (Groq)</span>
                        <span className="font-mono text-emerald-600 dark:text-emerald-400">Live</span>
                      </div>
                      <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                        Independent provider response with partial-failure resilience if another model times out.
                      </p>
                    </div>
                  </div>
                  <div className="rounded-lg border border-indigo-200 dark:border-indigo-900/70 bg-indigo-50/60 dark:bg-indigo-950/30 p-3 text-xs text-indigo-900 dark:text-indigo-200">
                    <strong>Independent AI Judge:</strong> Lists agreements, flags conflicting claims with severity, and notes open uncertainty without pretending scores prove truth.
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Capabilities Bento Grid */}
        <section id="capabilities" className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/40 py-16 sm:py-20">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
            <div className="max-w-2xl space-y-2">
              <p className="text-sm font-medium text-indigo-600 dark:text-indigo-400">Core Capabilities</p>
              <h2 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
                Built for transparent comparison, not single-model guesswork.
              </h2>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              <article className="md:col-span-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900 p-6 space-y-3">
                <GitCompare className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">01. Multi-Model AI Arena</h3>
                <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300 max-w-xl">
                  Fan out one prompt across multiple configured providers in parallel. Inspect response time, token usage, estimated costs, copy outputs, regenerate selectively, and keep healthy answers even when one provider fails.
                </p>
              </article>

              <article className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900 p-6 space-y-3">
                <Scale className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">02. Independent AI Judge</h3>
                <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                  Evaluates responses using a separately configurable model to highlight contradictions, missing information, and uncertainty notes.
                </p>
              </article>

              <article className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900 p-6 space-y-3">
                <MessageSquareText className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">03. Bounded Debate Mode</h3>
                <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                  Models review opposing points for a strictly capped rebuttal round to prevent runaway API spend.
                </p>
              </article>

              <article className="md:col-span-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900 p-6 space-y-3">
                <FileText className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">04. Document Intelligence & Chunking</h3>
                <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300 max-w-xl">
                  Upload validated PDF, TXT, or DOCX files. Apache Tika verifies magic bytes before extracting text into token-bounded chunks for multi-model Q&A with page references.
                </p>
              </article>

              <article className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900 p-6 space-y-3">
                <SlidersHorizontal className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">05. Smart Task Router</h3>
                <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                  Routes Coding, Education, Writing, Summarization, Reasoning, and Document tasks by configured capability and limits.
                </p>
              </article>

              <article className="md:col-span-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900 p-6 space-y-3">
                <Shield className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">06. Quota & Credential Governance</h3>
                <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300 max-w-xl">
                  BCrypt authentication, AES-256-GCM encrypted API keys, per-provider daily ceilings, and append-only usage logs keep spend and access strictly bounded.
                </p>
              </article>
            </div>
          </div>
        </section>

        {/* Providers & How it works */}
        <section id="providers" className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-16 sm:py-20 space-y-14">
          <div className="space-y-6">
            <div className="space-y-2 max-w-2xl">
              <p className="text-sm font-medium text-indigo-600 dark:text-indigo-400">Official Integrations</p>
              <h2 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
                Modular provider adapters with zero scraping.
              </h2>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {PROVIDERS.map((p) => (
                <div key={p.name} className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-2">
                  <div className="text-xs text-slate-500 dark:text-slate-400">{p.status}</div>
                  <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">{p.name}</h3>
                  <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">{p.detail}</p>
                </div>
              ))}
            </div>
          </div>

          <div className="border-t border-slate-200 dark:border-slate-800 pt-14 space-y-6">
            <h2 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
              How It Works
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
              {HOW_IT_WORKS.map((item) => (
                <div key={item.step} className="space-y-2">
                  <div className="font-mono text-xs text-indigo-600 dark:text-indigo-400 tabular-nums">{item.step}</div>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{item.title}</h3>
                  <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">{item.detail}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Pricing */}
        <section id="pricing" className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/40 py-16 sm:py-20">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
            <div className="space-y-2 max-w-2xl">
              <p className="text-sm font-medium text-indigo-600 dark:text-indigo-400">Simple Pricing</p>
              <h2 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
                Two honest plans in Indian Rupees — Free forever or Pro for ₹20/month.
              </h2>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 max-w-4xl">
              {PRICING_TIERS.map((tier) => (
                <div
                  key={tier.name}
                  className={`rounded-lg border p-6 flex flex-col justify-between gap-6 ${
                    tier.highlighted
                      ? 'border-indigo-500 bg-indigo-50/30 dark:bg-indigo-950/20'
                      : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
                  }`}
                >
                  <div className="space-y-4">
                    <div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">{tier.audience}</div>
                      <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100 mt-0.5">{tier.name}</h3>
                    </div>
                    <div className="flex items-baseline gap-1.5">
                      <span className="text-3xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">{tier.price}</span>
                      <span className="text-xs text-slate-500 dark:text-slate-400">{tier.cadence}</span>
                    </div>
                    <dl className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                      {tier.limits.map((lim) => (
                        <div key={lim.label} className="py-2.5 flex items-center justify-between gap-2">
                          <dt className="text-slate-500 dark:text-slate-400">{lim.label}</dt>
                          <dd className="font-mono font-medium text-slate-900 dark:text-slate-100 tabular-nums">{lim.value}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigateAuth('register')}
                    className={`w-full py-2.5 px-4 text-xs font-medium rounded-lg transition-colors cursor-pointer ${
                      tier.highlighted
                        ? 'bg-indigo-600 hover:bg-indigo-700 text-white'
                        : 'border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {tier.cta}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* FAQ */}
        <section id="faq" className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-16 sm:py-20 space-y-8">
          <h2 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-50 text-center">
            Frequently Asked Questions
          </h2>
          <div className="divide-y divide-slate-200 dark:divide-slate-800 border-t border-b border-slate-200 dark:border-slate-800">
            {FAQS.map((item, idx) => {
              const isOpen = openFaq === idx;
              return (
                <div key={item.q}>
                  <button
                    type="button"
                    onClick={() => setOpenFaq(isOpen ? null : idx)}
                    className="w-full py-4 flex items-center justify-between gap-4 text-left text-sm font-medium text-slate-900 dark:text-slate-100 cursor-pointer"
                    aria-expanded={isOpen}
                  >
                    <span>{item.q}</span>
                    <ChevronDown
                      className={`w-4 h-4 shrink-0 text-slate-500 dark:text-slate-400 transition-transform ${
                        isOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                  {isOpen && (
                    <p className="pb-4 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                      {item.a}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs text-slate-500 dark:text-slate-400">
          <div className="space-y-1">
            <div className="font-semibold text-slate-900 dark:text-slate-100">NEXORA AI</div>
            <div>One Question. Multiple Minds. Better Decisions.</div>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <button
              type="button"
              onClick={onOpenWorkspace}
              className="hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
            >
              Dashboard
            </button>
            <button
              type="button"
              onClick={() => onNavigateAuth('login')}
              className="hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={onToggleTheme}
              className="inline-flex items-center gap-1.5 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
            >
              {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              {isDark ? 'Light Mode' : 'Dark Mode'}
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
