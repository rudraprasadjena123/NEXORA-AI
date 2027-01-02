/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { lazy, Suspense, useEffect, useState } from 'react';
import {
  BarChart3,
  ChevronDown,
  ChevronRight,
  Crown,
  Database,
  FileText,
  FolderTree,
  GitCompare,
  History,
  Home,
  Layers,
  LayoutDashboard,
  ListChecks,
  LogIn,
  LogOut,
  Menu,
  Moon,
  Palette,
  Scale,
  Server,
  Settings,
  Sun,
  Users,
  Volume2,
  X,
} from 'lucide-react';
import { LandingPage } from './components/LandingPage';
import { AuthPages, type AuthMode } from './components/AuthPages';
import { DashboardView } from './components/DashboardView';
import { ArenaView, type ProviderResponse } from './components/ArenaView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FirebaseProvider, useFirebaseAuth } from './components/FirebaseProvider';
import {
  attachCloudEvaluation,
  deleteCloudConversation,
  ensureUserProfile,
  listCloudConversations,
  recordCloudUsageLogs,
  saveCloudConversation,
  syncUserDailyUsage,
  updateCloudConversationMeta,
} from './lib/firestoreStore';
import { isRemoteBackendConfigured } from './lib/apiClient';
import { nexoraApi, type ConversationDetailResponseDto, type ConversationDto } from './lib/nexoraApi';
import type { DebateRunResult, JudgeEvaluationResult } from './components/ComparisonView';
import type { SavedConversation } from './components/HistoryView';
import type { ProfileTaskCategory, ProfileThemePreference } from './components/ProfileView';
import { UpgradeModal, type MediaUsageState, type SubscriptionInfo } from './components/UpgradeModal';
import { getPlanDefinition, type PlanTier } from './lib/plans';

function mapRemoteConversationSummary(dto: ConversationDto): SavedConversation {
  const mode: SavedConversation['mode'] =
    dto.mode === 'COMPARISON' ? 'JUDGE' : dto.mode;
  return {
    id: dto.id,
    title: dto.title,
    mode,
    question: dto.title,
    responses: [],
    pinned: dto.pinned,
    createdAt: dto.updatedAt || dto.createdAt,
  };
}

function hydrateFromDetail(detail: ConversationDetailResponseDto): {
  mode: SavedConversation['mode'];
  question: string;
  messageId: string | null;
  responses: ProviderResponse[];
  evaluation: JudgeEvaluationResult | null;
  debate: DebateRunResult | null;
  documentAnswer?: string;
} {
  const messages = detail.messages ?? [];
  const latest = messages[messages.length - 1];
  const round1: ProviderResponse[] = (latest?.responses ?? [])
    .filter((r) => r.roundNumber === 1)
    .map((r) => ({
      modelId: r.modelId,
      provider: r.provider,
      modelDisplayName: r.modelDisplayName,
      status: r.status === 'ERROR' ? 'ERROR' : r.status,
      text: r.text ?? undefined,
      errorCode: r.errorCode ?? undefined,
      latencyMs: r.latencyMs ?? 0,
      inputTokens: r.inputTokens ?? undefined,
      outputTokens: r.outputTokens ?? undefined,
    }));
  const rebuttals: ProviderResponse[] = (latest?.responses ?? [])
    .filter((r) => r.roundNumber === 2)
    .map((r) => ({
      modelId: r.modelId,
      provider: r.provider,
      modelDisplayName: r.modelDisplayName,
      status: r.status === 'ERROR' ? 'ERROR' : r.status,
      text: r.text ?? undefined,
      errorCode: r.errorCode ?? undefined,
      latencyMs: r.latencyMs ?? 0,
      inputTokens: r.inputTokens ?? undefined,
      outputTokens: r.outputTokens ?? undefined,
    }));
  const latestEval = latest?.evaluations?.[0];
  const mappedEval: JudgeEvaluationResult | null = latestEval
    ? {
        judgeModelId: latestEval.judgeModelId,
        judgeModelName: latestEval.judgeModelName,
        evaluationType: latestEval.evaluationType,
        similarities: latestEval.similarities ?? [],
        disagreements: latestEval.disagreements ?? [],
        rubric: latestEval.rubric ?? [],
        consolidatedAnswer: latestEval.consolidatedAnswer,
        uncertaintyNotes: latestEval.uncertaintyNotes,
        disclaimer: latestEval.disclaimer,
        latencyMs: 0,
      }
    : null;
  const mappedDebate: DebateRunResult | null =
    latestEval?.evaluationType === 'DEBATE_VERDICT' && mappedEval
      ? {
          initialResponses: round1,
          rebuttalResponses: rebuttals,
          verdict: mappedEval,
          roundsExecuted: rebuttals.length > 0 ? 1 : 0,
          dailyUsed: 0,
          dailyLimit: 0,
        }
      : null;
  const mode: SavedConversation['mode'] =
    detail.conversation.mode === 'COMPARISON' ? 'JUDGE' : detail.conversation.mode;
  return {
    mode,
    question: latest?.content || detail.conversation.title,
    messageId: latest?.id ?? null,
    responses: round1,
    evaluation: mappedEval && latestEval?.evaluationType === 'JUDGE' ? mappedEval : null,
    debate: mappedDebate,
    documentAnswer: mode === 'DOCUMENT_QA' ? round1[0]?.text : undefined,
  };
}

const ComparisonView = lazy(() =>
  import('./components/ComparisonView').then((m) => ({ default: m.ComparisonView }))
);
const DocumentsView = lazy(() =>
  import('./components/DocumentsView').then((m) => ({ default: m.DocumentsView }))
);
const HistoryView = lazy(() =>
  import('./components/HistoryView').then((m) => ({ default: m.HistoryView }))
);
const UsageView = lazy(() =>
  import('./components/UsageView').then((m) => ({ default: m.UsageView }))
);
const ArchitectureView = lazy(() =>
  import('./components/ArchitectureView').then((m) => ({ default: m.ArchitectureView }))
);
const SchemaExplorerView = lazy(() =>
  import('./components/SchemaExplorerView').then((m) => ({ default: m.SchemaExplorerView }))
);
const FolderStructureView = lazy(() =>
  import('./components/FolderStructureView').then((m) => ({ default: m.FolderStructureView }))
);
const DesignSystemView = lazy(() =>
  import('./components/DesignSystemView').then((m) => ({ default: m.DesignSystemView }))
);
const RoadmapView = lazy(() =>
  import('./components/RoadmapView').then((m) => ({ default: m.RoadmapView }))
);
const Phase2BackendView = lazy(() =>
  import('./components/Phase2BackendView').then((m) => ({ default: m.Phase2BackendView }))
);
const MultiAgentView = lazy(() =>
  import('./components/MultiAgentView').then((m) => ({ default: m.MultiAgentView }))
);
const MediaStudioView = lazy(() =>
  import('./components/MediaStudioView').then((m) => ({ default: m.MediaStudioView }))
);
const ProfileView = lazy(() =>
  import('./components/ProfileView').then((m) => ({ default: m.ProfileView }))
);

const SECTION_PREFETCHERS: Partial<Record<SectionKey, () => Promise<unknown>>> = {
  multiagent: () => import('./components/MultiAgentView'),
  media: () => import('./components/MediaStudioView'),
  compare: () => import('./components/ComparisonView'),
  documents: () => import('./components/DocumentsView'),
  history: () => import('./components/HistoryView'),
  usage: () => import('./components/UsageView'),
  profile: () => import('./components/ProfileView'),
  phase2: () => import('./components/Phase2BackendView'),
  architecture: () => import('./components/ArchitectureView'),
  schema: () => import('./components/SchemaExplorerView'),
  folders: () => import('./components/FolderStructureView'),
  design: () => import('./components/DesignSystemView'),
  roadmap: () => import('./components/RoadmapView'),
};

function prefetchSection(key: SectionKey) {
  void SECTION_PREFETCHERS[key]?.();
}

type AppRoute = 'landing' | 'auth' | 'workspace';
type SectionKey =
  | 'dashboard'
  | 'arena'
  | 'multiagent'
  | 'media'
  | 'compare'
  | 'documents'
  | 'history'
  | 'usage'
  | 'profile'
  | 'phase2'
  | 'architecture'
  | 'schema'
  | 'folders'
  | 'design'
  | 'roadmap';

interface NavItem {
  key: SectionKey;
  label: string;
  subtitle: string;
  icon: typeof Layers;
  group: 'Workspace' | 'Developer';
}

const CONVERSATIONS_STORAGE_KEY = 'nexora-conversations-v1';
const PREFERENCES_STORAGE_KEY = 'nexora-preferences-v1';

const NAV_ITEMS: NavItem[] = [
  { key: 'arena', label: 'AI Arena', subtitle: 'Multi-model live router', icon: GitCompare, group: 'Workspace' },
  { key: 'multiagent', label: 'Multi-Agent Studio', subtitle: '2–8 role teams & synthesis', icon: Users, group: 'Workspace' },
  { key: 'media', label: 'Audio & Vision', subtitle: 'AI images, diagrams & TTS', icon: Volume2, group: 'Workspace' },
  { key: 'compare', label: 'Judge & Debate', subtitle: 'Disagreements & rubric', icon: Scale, group: 'Workspace' },
  { key: 'documents', label: 'Documents', subtitle: 'PDF/TXT summary & Q&A', icon: FileText, group: 'Workspace' },
  { key: 'history', label: 'History', subtitle: 'Saved sessions & exports', icon: History, group: 'Workspace' },
  { key: 'usage', label: 'Usage Analytics', subtitle: 'Calls, latency & quota', icon: BarChart3, group: 'Workspace' },
  { key: 'profile', label: 'Profile Settings', subtitle: 'Account & plans', icon: Settings, group: 'Workspace' },
  { key: 'dashboard', label: 'Dashboard', subtitle: 'Overview & readiness', icon: LayoutDashboard, group: 'Workspace' },
  { key: 'phase2', label: 'Backend & Auth', subtitle: 'Spring Boot, Flyway & JWT', icon: Server, group: 'Developer' },
  { key: 'architecture', label: 'Architecture', subtitle: 'Layers, Router & Security', icon: Layers, group: 'Developer' },
  { key: 'schema', label: 'Database ER Schema', subtitle: '17 MySQL 8 Tables & DDL', icon: Database, group: 'Developer' },
  { key: 'folders', label: 'Folder Structure', subtitle: 'Backend & Frontend Tree', icon: FolderTree, group: 'Developer' },
  { key: 'design', label: 'UI Design System', subtitle: 'Tokens & 10-Page Spec', icon: Palette, group: 'Developer' },
  { key: 'roadmap', label: 'Development Plan', subtitle: 'Phases 1 to 8', icon: ListChecks, group: 'Developer' },
];

function NexoraAppShell() {
  const { user, authReady, signOutUser } = useFirebaseAuth();
  const [route, setRoute] = useState<AppRoute>('landing');
  const [authMode, setAuthMode] = useState<AuthMode>('login');
  const [activeSection, setActiveSection] = useState<SectionKey>('arena');
  const [mobileOpen, setMobileOpen] = useState(false);
  const [devExpanded, setDevExpanded] = useState(false);

  const [profileDisplayName, setProfileDisplayName] = useState<string>('Guest');
  const [cloudDailyUsed, setCloudDailyUsed] = useState<number>(0);
  const [cloudDailyLimit, setCloudDailyLimit] = useState<number>(getPlanDefinition('FREE').dailyRequestsLimit);
  const [planTier, setPlanTier] = useState<PlanTier>('FREE');
  const [billingMode, setBillingMode] = useState<string>('free');
  const [subscriptionStatus, setSubscriptionStatus] = useState<'FREE' | 'ACTIVE' | 'CANCELLED' | 'EXPIRED'>('FREE');
  const [demoUsed, setDemoUsed] = useState<boolean>(false);
  const [razorpayConfigured, setRazorpayConfigured] = useState(false);
  const [razorpayMode, setRazorpayMode] = useState<'unconfigured' | 'test' | 'live' | 'invalid-prefix'>('unconfigured');
  const [webhookConfigured, setWebhookConfigured] = useState(false);
  const [subscription, setSubscription] = useState<SubscriptionInfo | null>(null);
  const [subscriptionHistory, setSubscriptionHistory] = useState<import('./lib/firestoreStore').StoredSubscriptionHistoryRecord[]>([]);
  const [upgradeModalOpen, setUpgradeModalOpen] = useState(false);
  const [mediaUsage, setMediaUsage] = useState<MediaUsageState>({
    ttsUsed: 0,
    ttsLimit: getPlanDefinition('FREE').audioTtsDailyLimit,
    transcribeUsed: 0,
    transcribeLimit: getPlanDefinition('FREE').audioTranscribeDailyLimit,
    visionUsed: 0,
    visionLimit: getPlanDefinition('FREE').visionDailyLimit,
    visualUsed: 0,
    visualLimit: getPlanDefinition('FREE').visualDailyLimit,
    imageGenUsed: 0,
    imageGenLimit: getPlanDefinition('FREE').imageGenDailyLimit,
  });

  const [defaultTaskCategory, setDefaultTaskCategory] = useState<ProfileTaskCategory>(() => {
    try {
      const raw = localStorage.getItem(PREFERENCES_STORAGE_KEY);
      if (!raw) return 'general';
      const parsed = JSON.parse(raw) as { defaultTaskCategory?: ProfileTaskCategory };
      return parsed.defaultTaskCategory || 'general';
    } catch {
      return 'general';
    }
  });

  const remoteMode = isRemoteBackendConfigured();

  // Shared live Arena -> Comparison/Judge/Debate state
  const [lastQuestion, setLastQuestion] = useState('');
  const [lastResponses, setLastResponses] = useState<ProviderResponse[]>([]);
  const [lastEvaluation, setLastEvaluation] = useState<JudgeEvaluationResult | null>(null);
  const [lastDebate, setLastDebate] = useState<DebateRunResult | null>(null);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [activeMessageId, setActiveMessageId] = useState<string | null>(null);
  const [reopenedDoc, setReopenedDoc] = useState<{
    title: string;
    question: string;
    answer: string;
  } | null>(null);

  // Guest fallback conversation history (replaced by Firestore cloud sync once signed in)
  const [conversations, setConversations] = useState<SavedConversation[]>(() => {
    try {
      const raw = localStorage.getItem(CONVERSATIONS_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed.slice(0, 50) as SavedConversation[]) : [];
    } catch {
      return [];
    }
  });

  const [themePreference, setThemePreference] = useState<ProfileThemePreference>(() => {
    try {
      const saved = localStorage.getItem('nexora-theme');
      if (saved === 'dark' || saved === 'light' || saved === 'system') return saved;
      return 'system';
    } catch {
      return 'system';
    }
  });

  const [isDark, setIsDark] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('nexora-theme');
      if (saved === 'dark') return true;
      if (saved === 'light') return false;
      return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
    } catch {
      return false;
    }
  });

  // Hydrate profile & conversations from Spring Boot (when VITE_API_BASE_URL is set) or Firestore (preview mode)
  useEffect(() => {
    if (!authReady) return;
    if (!user) {
      setProfileDisplayName('Guest');
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        if (remoteMode) {
          const profile = await nexoraApi.getProfile().catch(() => nexoraApi.getMe());
          if (cancelled) return;
          setProfileDisplayName(profile.fullName || user.displayName || 'NEXORA User');
          if (profile.theme === 'light' || profile.theme === 'dark' || profile.theme === 'system') {
            setThemePreference(profile.theme);
          }
          if (profile.usage) {
            setCloudDailyUsed(profile.usage.used);
            setCloudDailyLimit(profile.usage.limit);
          }
          const page = await nexoraApi.listConversations(0, 50);
          if (!cancelled) {
            setConversations((page.content ?? []).map(mapRemoteConversationSummary));
          }
          return;
        }

        const profile = await ensureUserProfile(user, {
          defaultTaskCategory,
          themePreference,
        });
        if (cancelled) return;
        setProfileDisplayName(profile.displayName);
        setDefaultTaskCategory(profile.defaultTaskCategory);
        setThemePreference(profile.themePreference);
        setCloudDailyUsed(profile.dailyUsed);
        setCloudDailyLimit(profile.dailyLimit);

        const cloudConvs = await listCloudConversations(user.uid);
        if (!cancelled) {
          setConversations(cloudConvs);
        }
      } catch (err) {
        console.error('Failed to hydrate workspace:', err);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [authReady, user?.uid, remoteMode]);

  // Hydrate active 2-plan state (Free ₹0 / Pro ₹20 INR) & media quotas from authoritative Express backend
  useEffect(() => {
    if (remoteMode || !authReady) return;
    let active = true;
    nexoraApi
      .getPlans()
      .then((res) => {
        if (!active) return;
        setPlanTier(res.currentTier);
        setBillingMode(res.billingMode || 'free');
        setSubscriptionStatus(res.subscriptionStatus ?? 'FREE');
        setDemoUsed(Boolean(res.demoUsed));
        setRazorpayConfigured(Boolean(res.razorpayConfigured));
        setRazorpayMode(res.razorpayMode ?? (res.razorpayConfigured ? 'test' : 'unconfigured'));
        setWebhookConfigured(Boolean(res.webhookConfigured));
        setSubscription(res.subscription ?? null);
        setSubscriptionHistory(Array.isArray(res.history) ? res.history : []);
        if (res.usage) {
          setCloudDailyUsed(res.usage.used);
          setCloudDailyLimit(res.usage.limit);
        }
        if (res.mediaUsage) {
          setMediaUsage(res.mediaUsage);
        }
      })
      .catch(() => {
        // Keep strict Free tier defaults on error
        if (!active) return;
        setPlanTier('FREE');
        setBillingMode('free');
        setSubscriptionStatus('FREE');
        setSubscription(null);
      });
    return () => {
      active = false;
    };
  }, [remoteMode, authReady, user?.uid]);

  // Persist guest conversation history only when signed out
  useEffect(() => {
    if (user) return;
    try {
      localStorage.setItem(CONVERSATIONS_STORAGE_KEY, JSON.stringify(conversations.slice(0, 50)));
    } catch {
      // ignore storage quota errors
    }
  }, [conversations, user]);

  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    const apply = (pref: ProfileThemePreference) => {
      const dark = pref === 'system' ? (media?.matches ?? false) : pref === 'dark';
      setIsDark(dark);
      document.documentElement.classList.toggle('dark', dark);
      document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    };
    apply(themePreference);
    try {
      localStorage.setItem('nexora-theme', themePreference);
    } catch {
      // ignore storage errors
    }
    if (themePreference === 'system' && media) {
      const onChange = () => apply('system');
      media.addEventListener('change', onChange);
      return () => media.removeEventListener('change', onChange);
    }
    return undefined;
  }, [themePreference]);

  useEffect(() => {
    try {
      localStorage.setItem(PREFERENCES_STORAGE_KEY, JSON.stringify({ defaultTaskCategory }));
    } catch {
      // ignore storage errors
    }
  }, [defaultTaskCategory]);

  const toggleTheme = () => setThemePreference(isDark ? 'light' : 'dark');

  const openAuth = (mode: 'login' | 'register') => {
    setAuthMode(mode);
    setRoute('auth');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const openWorkspace = (section: SectionKey = 'arena') => {
    setActiveSection(section);
    setRoute('workspace');
    setMobileOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  if (route === 'landing') {
    return (
      <LandingPage
        isDark={isDark}
        onToggleTheme={toggleTheme}
        onNavigateAuth={openAuth}
        onOpenWorkspace={() => openWorkspace('arena')}
      />
    );
  }

  if (route === 'auth') {
    return (
      <AuthPages
        mode={authMode}
        onChangeMode={setAuthMode}
        onBackHome={() => {
          setRoute('landing');
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
        onAuthenticated={() => openWorkspace('arena')}
        onContinueGuest={() => openWorkspace('arena')}
      />
    );
  }

  const activeNav = NAV_ITEMS.find((item) => item.key === activeSection) ?? NAV_ITEMS[0];
  const displayName = user ? profileDisplayName || user.displayName || 'NEXORA User' : 'Guest';
  const accountEmail = user?.email || 'Not signed in';

  const workspaceItems = NAV_ITEMS.filter((item) => item.group === 'Workspace');
  const developerItems = NAV_ITEMS.filter((item) => item.group === 'Developer');

  const renderNavButton = (item: NavItem) => {
    const Icon = item.icon;
    const active = item.key === activeSection;
    return (
      <button
        key={item.key}
        type="button"
        onClick={() => openWorkspace(item.key)}
        onMouseEnter={() => prefetchSection(item.key)}
        onFocus={() => prefetchSection(item.key)}
        className={`w-full flex items-start gap-3 px-3 py-2.5 rounded-lg text-left transition-colors cursor-pointer ${
          active
            ? 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300'
            : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/60'
        }`}
      >
        <Icon
          className={`w-4 h-4 mt-0.5 shrink-0 ${
            active ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-400'
          }`}
        />
        <div className="min-w-0">
          <div className="text-sm font-medium whitespace-nowrap truncate">{item.label}</div>
          <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
            {item.subtitle}
          </div>
        </div>
      </button>
    );
  };

  const sidebarContent = (
    <div className="flex flex-col h-full">
      <div className="h-16 px-5 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 shrink-0">
        <button
          type="button"
          onClick={() => openWorkspace('arena')}
          className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
          style={{ fontFamily: 'var(--font-display)' }}
        >
          NEXORA AI
        </button>
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          className="lg:hidden p-2 rounded-md text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          aria-label="Close navigation menu"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <nav className="flex-1 p-3 space-y-5 overflow-y-auto" aria-label="Workspace navigation">
        <div className="space-y-1">
          <div className="px-3 pb-1 text-xs font-medium text-slate-500 dark:text-slate-400">
            Workspace
          </div>
          {workspaceItems.map(renderNavButton)}
        </div>

        <div className="space-y-1 pt-2 border-t border-slate-200 dark:border-slate-800">
          <button
            type="button"
            onClick={() => setDevExpanded((open) => !open)}
            aria-expanded={devExpanded}
            className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800/50 transition-colors cursor-pointer"
          >
            <span>Developer Blueprint</span>
            {devExpanded ? (
              <ChevronDown className="w-3.5 h-3.5" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" />
            )}
          </button>
          {devExpanded && <div className="space-y-1">{developerItems.map(renderNavButton)}</div>}
        </div>
      </nav>

      <div className="p-3 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
        {user ? (
          <div className="px-3 py-2 flex items-center gap-2.5">
            {user.photoURL ? (
              <img
                src={user.photoURL}
                alt={displayName}
                referrerPolicy="no-referrer"
                className="w-7 h-7 rounded-full border border-slate-200 dark:border-slate-700 shrink-0"
              />
            ) : (
              <div className="w-7 h-7 rounded-full bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 text-xs font-semibold flex items-center justify-center shrink-0">
                {displayName.slice(0, 1).toUpperCase()}
              </div>
            )}
            <div className="min-w-0">
              <div className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                {displayName}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {accountEmail}
              </div>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => openAuth('login')}
            className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-950/70 cursor-pointer"
          >
            <LogIn className="w-4 h-4" />
            Sign In / Register
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            setRoute('landing');
            setMobileOpen(false);
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/60 cursor-pointer"
        >
          <Home className="w-4 h-4 text-slate-400" />
          View Landing Page
        </button>

        {user && (
          <button
            type="button"
            onClick={async () => {
              await signOutUser();
              setRoute('landing');
              setMobileOpen(false);
            }}
            className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/60 cursor-pointer"
          >
            <LogOut className="w-4 h-4 text-slate-400" />
            Sign Out
          </button>
        )}
      </div>
    </div>
  );

  return (
    <div id="top" className="min-h-screen flex bg-slate-100 dark:bg-[#090e1a] text-slate-900 dark:text-slate-100">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1424] sticky top-0 h-screen shadow-[1px_0_0_rgba(15,23,42,0.03)] dark:shadow-none">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/50 backdrop-blur-[1px]"
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative w-72 max-w-[85vw] h-full bg-white dark:bg-[#0d1424] border-r border-slate-200 dark:border-slate-800 z-10">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-16 sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-[#0d1424]/95 backdrop-blur-sm px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)] dark:shadow-none">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="lg:hidden p-2 -ml-2 rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              aria-label="Open navigation menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-500 dark:text-slate-400 hidden sm:inline whitespace-nowrap">
                NEXORA AI
              </span>
              <span className="text-slate-300 dark:text-slate-700 hidden sm:inline">/</span>
              <span className="font-medium text-slate-900 dark:text-slate-100 truncate">
                {activeNav.label}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setUpgradeModalOpen(true)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                planTier === 'PRO'
                  ? 'border-indigo-300 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300'
                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:border-indigo-400'
              }`}
            >
              <Crown className="w-3.5 h-3.5" />
              <span>
                {planTier === 'PRO'
                  ? billingMode === 'demo'
                    ? 'Pro Demo · 30d'
                    : 'Pro · ₹20/mo'
                  : 'Free · Upgrade ₹20'}
              </span>
            </button>
            <button
              type="button"
              onClick={toggleTheme}
              className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
            >
              {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              <span className="hidden sm:inline">{isDark ? 'Light Mode' : 'Dark Mode'}</span>
            </button>
          </div>
        </header>

        <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10">
          <Suspense
            fallback={
              <div
                className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-8 text-sm text-slate-500 dark:text-slate-400"
                role="status"
                aria-live="polite"
              >
                Loading workspace view...
              </div>
            }
          >
            {activeSection === 'arena' && (
              <ArenaView
                defaultTaskCategory={defaultTaskCategory}
                userId={user?.uid ?? null}
                planTier={planTier}
                onOpenUpgrade={() => setUpgradeModalOpen(true)}
                onMediaUsageUpdate={setMediaUsage}
                onOpenImageStudio={() => openWorkspace('media')}
                onResultReady={(q, resps, meta) => {
                  setLastQuestion(q);
                  setLastResponses(resps);
                  setLastEvaluation(null);
                  setLastDebate(null);
                  const id =
                    meta?.conversationId ??
                    `conv-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
                  setActiveConvId(id);
                  setActiveMessageId(meta?.messageId ?? null);
                  const entry: SavedConversation = {
                    id,
                    title: q.trim().slice(0, 64) || 'Untitled Arena Query',
                    mode: 'ARENA',
                    question: q,
                    responses: resps,
                    evaluation: null,
                    debate: null,
                    pinned: false,
                    createdAt: new Date().toISOString(),
                  };
                  setConversations((prev) => [entry, ...prev.filter((c) => c.id !== id)].slice(0, 50));

                  if (meta?.dailyUsed !== undefined) setCloudDailyUsed(meta.dailyUsed);
                  if (meta?.dailyLimit !== undefined) setCloudDailyLimit(meta.dailyLimit);

                  if (user && !remoteMode) {
                    const nextUsed = Math.min(cloudDailyLimit, cloudDailyUsed + resps.length);
                    setCloudDailyUsed(nextUsed);
                    void saveCloudConversation(user.uid, entry).catch(console.error);
                    void recordCloudUsageLogs(
                      user.uid,
                      resps.map((r) => ({
                        provider: r.provider,
                        modelId: r.modelId,
                        requestType: 'ARENA',
                        outcome: r.status,
                        latencyMs: r.latencyMs,
                        inputTokens: r.inputTokens ?? Math.ceil(q.length / 4),
                        outputTokens: r.outputTokens ?? (r.text ? Math.ceil(r.text.length / 4) : 0),
                        errorCode: r.errorCode,
                      }))
                    ).catch(console.error);
                    void syncUserDailyUsage(user.uid, nextUsed).catch(console.error);
                  }
                }}
                onOpenComparison={() => openWorkspace('compare')}
              />
            )}
            {activeSection === 'multiagent' && (
              <MultiAgentView
                userId={user?.uid ?? null}
                planTier={planTier}
                onOpenUpgrade={() => setUpgradeModalOpen(true)}
                onRequestSignIn={() => openAuth('login')}
                onSessionCompleted={(s) => {
                  if (!remoteMode) {
                    const entry: SavedConversation = {
                      id: s.id,
                      title: s.prompt.trim().slice(0, 64) || 'Multi-Agent Session',
                      mode: 'MULTI_AGENT',
                      question: s.prompt,
                      responses: [],
                      documentAnswer: s.finalAnswer,
                      pinned: false,
                      createdAt: new Date().toISOString(),
                    };
                    setConversations((prev) => [entry, ...prev.filter((c) => c.id !== s.id)].slice(0, 50));
                  }
                }}
              />
            )}
            {activeSection === 'media' && (
              <MediaStudioView
                planTier={planTier}
                mediaUsage={mediaUsage}
                onMediaUsageUpdate={setMediaUsage}
                onOpenUpgrade={() => setUpgradeModalOpen(true)}
              />
            )}
            {activeSection === 'compare' && (
              <ComparisonView
                question={lastQuestion}
                responses={lastResponses}
                evaluation={lastEvaluation}
                debate={lastDebate}
                conversationId={remoteMode ? activeConvId : null}
                messageId={remoteMode ? activeMessageId : null}
                onSetEvaluation={(ev, meta) => {
                  setLastEvaluation(ev);
                  const targetConvId = meta?.conversationId ?? activeConvId;
                  if (meta?.conversationId) setActiveConvId(meta.conversationId);
                  if (meta?.messageId) setActiveMessageId(meta.messageId);
                  if (targetConvId && ev) {
                    setConversations((prev) =>
                      prev.map((c) =>
                        c.id === targetConvId ? { ...c, mode: 'JUDGE', evaluation: ev } : c
                      )
                    );
                    if (user && !remoteMode) {
                      void attachCloudEvaluation(user.uid, targetConvId, 'JUDGE', ev, lastDebate).catch(
                        console.error
                      );
                    }
                  }
                }}
                onSetDebate={(dbResult, meta) => {
                  setLastDebate(dbResult);
                  const targetConvId = meta?.conversationId ?? activeConvId;
                  if (meta?.conversationId) setActiveConvId(meta.conversationId);
                  if (meta?.messageId) setActiveMessageId(meta.messageId);
                  if (targetConvId && dbResult) {
                    setConversations((prev) =>
                      prev.map((c) =>
                        c.id === targetConvId ? { ...c, mode: 'DEBATE', debate: dbResult } : c
                      )
                    );
                    if (user && !remoteMode) {
                      void attachCloudEvaluation(
                        user.uid,
                        targetConvId,
                        'DEBATE',
                        lastEvaluation,
                        dbResult
                      ).catch(console.error);
                    }
                  }
                }}
                onGoToArena={() => openWorkspace('arena')}
              />
            )}
            {activeSection === 'documents' && (
              <DocumentsView
                userId={user?.uid ?? null}
                planTier={planTier}
                onOpenUpgrade={() => setUpgradeModalOpen(true)}
                reopenedEntry={reopenedDoc}
                onDocumentAnalyzed={(entry) => {
                  setReopenedDoc(null);
                  const docId =
                    entry.conversationId ??
                    `doc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
                  const docConv: SavedConversation = {
                    id: docId,
                    title: entry.filename,
                    mode: 'DOCUMENT_QA',
                    question: entry.question,
                    responses: [],
                    documentAnswer: entry.answer,
                    pinned: false,
                    createdAt: new Date().toISOString(),
                  };
                  setConversations((prev) => [docConv, ...prev.filter((c) => c.id !== docId)].slice(0, 50));
                  if (user && !remoteMode) {
                    const nextUsed = Math.min(cloudDailyLimit, cloudDailyUsed + 1);
                    setCloudDailyUsed(nextUsed);
                    void saveCloudConversation(user.uid, docConv).catch(console.error);
                    void recordCloudUsageLogs(user.uid, [
                      {
                        provider: 'gemini',
                        modelId: entry.modelUsed || 'gemini-3.5-flash-lite',
                        requestType: 'DOC_QA',
                        outcome: 'SUCCESS',
                        latencyMs: entry.latencyMs ?? 0,
                        inputTokens: Math.ceil(entry.question.length / 4),
                        outputTokens: Math.ceil(entry.answer.length / 4),
                      },
                    ]).catch(console.error);
                    void syncUserDailyUsage(user.uid, nextUsed).catch(console.error);
                  }
                }}
              />
            )}
            {activeSection === 'history' && (
              <HistoryView
                conversations={conversations}
                planTier={planTier}
                onOpenUpgrade={() => setUpgradeModalOpen(true)}
                syncLabel={
                  remoteMode && user
                    ? 'Synced privately via Spring Boot & MySQL (zero API keys stored).'
                    : user
                    ? 'Synced privately via Cloud Firestore (zero API keys stored).'
                    : 'Stored locally in your browser preview (zero API keys stored).'
                }
                onRename={(id, title) => {
                  setConversations((prev) => prev.map((c) => (c.id === id ? { ...c, title } : c)));
                  if (user) {
                    if (remoteMode) {
                      void nexoraApi.updateConversation(id, { title }).catch(console.error);
                    } else {
                      void updateCloudConversationMeta(user.uid, id, { title }).catch(console.error);
                    }
                  }
                }}
                onTogglePin={(id) => {
                  const target = conversations.find((c) => c.id === id);
                  const nextPinned = target ? !target.pinned : true;
                  setConversations((prev) =>
                    prev.map((c) => (c.id === id ? { ...c, pinned: nextPinned } : c))
                  );
                  if (user) {
                    if (remoteMode) {
                      void nexoraApi.updateConversation(id, { pinned: nextPinned }).catch(console.error);
                    } else {
                      void updateCloudConversationMeta(user.uid, id, { pinned: nextPinned }).catch(
                        console.error
                      );
                    }
                  }
                }}
                onDelete={(id) => {
                  setConversations((prev) => prev.filter((c) => c.id !== id));
                  if (activeConvId === id) {
                    setActiveConvId(null);
                    setActiveMessageId(null);
                  }
                  if (user) {
                    if (remoteMode) {
                      void nexoraApi.deleteConversation(id).catch(console.error);
                    } else {
                      void deleteCloudConversation(user.uid, id).catch(console.error);
                    }
                  }
                }}
                onOpenConversation={async (conv) => {
                  let hydrated = conv;
                  if (remoteMode && user && conv.responses.length === 0 && !conv.documentAnswer) {
                    try {
                      const detail = await nexoraApi.getConversationDetail(conv.id);
                      const mapped = hydrateFromDetail(detail);
                      setActiveMessageId(mapped.messageId);
                      hydrated = {
                        ...conv,
                        mode: mapped.mode,
                        question: mapped.question,
                        responses: mapped.responses,
                        evaluation: mapped.evaluation,
                        debate: mapped.debate,
                        documentAnswer: mapped.documentAnswer,
                      };
                      setConversations((prev) =>
                        prev.map((c) => (c.id === conv.id ? hydrated : c))
                      );
                    } catch (err) {
                      console.error('Failed to load conversation detail:', err);
                    }
                  }
                  if (hydrated.mode === 'MULTI_AGENT') {
                    openWorkspace('multiagent');
                  } else if (hydrated.mode === 'DOCUMENT_QA') {
                    setReopenedDoc({
                      title: hydrated.title,
                      question: hydrated.question,
                      answer: hydrated.documentAnswer || '',
                    });
                    openWorkspace('documents');
                  } else {
                    setActiveConvId(hydrated.id);
                    setLastQuestion(hydrated.question);
                    setLastResponses(hydrated.responses);
                    setLastEvaluation(hydrated.evaluation ?? null);
                    setLastDebate(hydrated.debate ?? null);
                    openWorkspace('compare');
                  }
                }}
              />
            )}
            {activeSection === 'usage' && <UsageView userId={user?.uid} />}
            {activeSection === 'profile' && (
              <ProfileView
                userId={user?.uid ?? null}
                displayName={displayName}
                email={accountEmail}
                photoUrl={user?.photoURL ?? undefined}
                defaultTaskCategory={defaultTaskCategory}
                themePreference={themePreference}
                dailyUsed={user ? cloudDailyUsed : undefined}
                dailyLimit={cloudDailyLimit}
                planTier={planTier}
                mediaUsage={mediaUsage}
                onOpenUpgrade={() => setUpgradeModalOpen(true)}
                onUpdateProfile={({ fullName, defaultTaskCategory: nextTask, theme: nextTheme }) => {
                  setProfileDisplayName(fullName);
                  setDefaultTaskCategory(nextTask);
                  setThemePreference(nextTheme);
                }}
                onRequestSignIn={() => openAuth('login')}
                onAccountDeleted={() => {
                  setProfileDisplayName('Guest');
                  setConversations([]);
                  setActiveConvId(null);
                  setActiveMessageId(null);
                  setLastQuestion('');
                  setLastResponses([]);
                  setLastEvaluation(null);
                  setLastDebate(null);
                  try {
                    localStorage.removeItem(CONVERSATIONS_STORAGE_KEY);
                    localStorage.removeItem(PREFERENCES_STORAGE_KEY);
                  } catch {
                    // ignore storage errors
                  }
                  setRoute('landing');
                }}
              />
            )}
            {activeSection === 'dashboard' && (
              <DashboardView
                userName={displayName}
                onNavigate={(target) => openWorkspace(target)}
              />
            )}
            {activeSection === 'phase2' && <Phase2BackendView />}
            {activeSection === 'architecture' && <ArchitectureView />}
            {activeSection === 'schema' && <SchemaExplorerView />}
            {activeSection === 'folders' && <FolderStructureView />}
            {activeSection === 'design' && (
              <DesignSystemView isDark={isDark} onToggleTheme={toggleTheme} />
            )}
            {activeSection === 'roadmap' && <RoadmapView />}
          </Suspense>
        </main>

        <footer className="border-t border-slate-200 dark:border-slate-800 px-4 sm:px-6 lg:px-8 py-5 text-xs text-slate-500 dark:text-slate-400 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <span>NEXORA AI — Multi-Model Intelligence Platform</span>
          <span>
            {remoteMode ? 'Spring Boot + MySQL Production Mode' : 'Free (₹0) & Pro (₹20/mo) · Audio & Vision Studio'}
          </span>
        </footer>
      </div>

      <UpgradeModal
        open={upgradeModalOpen}
        currentTier={planTier}
        billingMode={billingMode}
        subscriptionStatus={subscriptionStatus}
        demoUsed={demoUsed}
        razorpayConfigured={razorpayConfigured}
        razorpayMode={razorpayMode}
        webhookConfigured={webhookConfigured}
        subscription={subscription}
        history={subscriptionHistory}
        userId={user?.uid ?? null}
        userName={displayName}
        userEmail={accountEmail}
        onClose={() => setUpgradeModalOpen(false)}
        onPlanChanged={(next) => {
          setPlanTier(next.tier);
          setBillingMode(next.billingMode);
          if (next.subscriptionStatus) setSubscriptionStatus(next.subscriptionStatus);
          if (next.demoUsed !== undefined) setDemoUsed(next.demoUsed);
          if (next.subscription !== undefined) setSubscription(next.subscription);
          if (next.history) setSubscriptionHistory(next.history);
          if (next.dailyUsed !== undefined) setCloudDailyUsed(next.dailyUsed);
          if (next.dailyLimit !== undefined) setCloudDailyLimit(next.dailyLimit);
          if (next.mediaUsage) setMediaUsage(next.mediaUsage);
        }}
      />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <FirebaseProvider>
        <NexoraAppShell />
      </FirebaseProvider>
    </ErrorBoundary>
  );
}
