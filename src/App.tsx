/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { lazy, Suspense, useEffect, useState } from 'react';
import {
  BarChart3,
  ChevronDown,
  ChevronRight,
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
import type { DebateRunResult, JudgeEvaluationResult } from './components/ComparisonView';
import type { SavedConversation } from './components/HistoryView';
import type { ProfileTaskCategory, ProfileThemePreference } from './components/ProfileView';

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
const ProfileView = lazy(() =>
  import('./components/ProfileView').then((m) => ({ default: m.ProfileView }))
);

const SECTION_PREFETCHERS: Partial<Record<SectionKey, () => Promise<unknown>>> = {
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
  { key: 'compare', label: 'Judge & Debate', subtitle: 'Disagreements & rubric', icon: Scale, group: 'Workspace' },
  { key: 'documents', label: 'Documents', subtitle: 'PDF/TXT summary & Q&A', icon: FileText, group: 'Workspace' },
  { key: 'history', label: 'History', subtitle: 'Saved sessions & exports', icon: History, group: 'Workspace' },
  { key: 'usage', label: 'Usage Analytics', subtitle: 'Calls, latency & quota', icon: BarChart3, group: 'Workspace' },
  { key: 'profile', label: 'Profile Settings', subtitle: 'Account & preferences', icon: Settings, group: 'Workspace' },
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
  const [cloudDailyLimit, setCloudDailyLimit] = useState<number>(100);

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

  // Shared live Arena -> Comparison/Judge/Debate state
  const [lastQuestion, setLastQuestion] = useState('');
  const [lastResponses, setLastResponses] = useState<ProviderResponse[]>([]);
  const [lastEvaluation, setLastEvaluation] = useState<JudgeEvaluationResult | null>(null);
  const [lastDebate, setLastDebate] = useState<DebateRunResult | null>(null);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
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

  // Hydrate cloud profile & conversations whenever Firebase Auth resolves a signed-in user
  useEffect(() => {
    if (!authReady) return;
    if (!user) {
      setProfileDisplayName('Guest');
      return;
    }

    let cancelled = false;
    (async () => {
      try {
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
        console.error('Failed to hydrate cloud workspace:', err);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [authReady, user?.uid]);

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
    const apply = (pref: ProfileThemePreference) => {
      if (pref === 'system') {
        const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
        setIsDark(prefersDark);
        document.documentElement.classList.toggle('dark', prefersDark);
      } else {
        const dark = pref === 'dark';
        setIsDark(dark);
        document.documentElement.classList.toggle('dark', dark);
      }
    };
    apply(themePreference);
    try {
      localStorage.setItem('nexora-theme', themePreference);
    } catch {
      // ignore storage errors
    }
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
    <div id="top" className="min-h-screen flex bg-slate-50 dark:bg-[#0B1120] text-slate-900 dark:text-slate-100">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 sticky top-0 h-screen">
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
          <aside className="relative w-72 max-w-[85vw] h-full bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 z-10">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-16 sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4">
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

          <button
            type="button"
            onClick={toggleTheme}
            className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
          >
            {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">{isDark ? 'Light Mode' : 'Dark Mode'}</span>
          </button>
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
                onResultReady={(q, resps) => {
                  setLastQuestion(q);
                  setLastResponses(resps);
                  setLastEvaluation(null);
                  setLastDebate(null);
                  const id = `conv-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
                  setActiveConvId(id);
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
                  setConversations((prev) => [entry, ...prev].slice(0, 50));

                  if (user) {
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
            {activeSection === 'compare' && (
              <ComparisonView
                question={lastQuestion}
                responses={lastResponses}
                evaluation={lastEvaluation}
                debate={lastDebate}
                onSetEvaluation={(ev) => {
                  setLastEvaluation(ev);
                  if (activeConvId && ev) {
                    setConversations((prev) =>
                      prev.map((c) =>
                        c.id === activeConvId ? { ...c, mode: 'JUDGE', evaluation: ev } : c
                      )
                    );
                    if (user) {
                      void attachCloudEvaluation(user.uid, activeConvId, 'JUDGE', ev, lastDebate).catch(
                        console.error
                      );
                    }
                  }
                }}
                onSetDebate={(dbResult) => {
                  setLastDebate(dbResult);
                  if (activeConvId && dbResult) {
                    setConversations((prev) =>
                      prev.map((c) =>
                        c.id === activeConvId ? { ...c, mode: 'DEBATE', debate: dbResult } : c
                      )
                    );
                    if (user) {
                      void attachCloudEvaluation(
                        user.uid,
                        activeConvId,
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
                reopenedEntry={reopenedDoc}
                onDocumentAnalyzed={(entry) => {
                  setReopenedDoc(null);
                  const docConv: SavedConversation = {
                    id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                    title: entry.filename,
                    mode: 'DOCUMENT_QA',
                    question: entry.question,
                    responses: [],
                    documentAnswer: entry.answer,
                    pinned: false,
                    createdAt: new Date().toISOString(),
                  };
                  setConversations((prev) => [docConv, ...prev].slice(0, 50));
                  if (user) {
                    const nextUsed = Math.min(cloudDailyLimit, cloudDailyUsed + 1);
                    setCloudDailyUsed(nextUsed);
                    void saveCloudConversation(user.uid, docConv).catch(console.error);
                    void recordCloudUsageLogs(user.uid, [
                      {
                        provider: 'gemini',
                        modelId: 'gemini-3.5-flash-lite',
                        requestType: 'DOC_QA',
                        outcome: 'SUCCESS',
                        latencyMs: 0,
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
                onRename={(id, title) => {
                  setConversations((prev) => prev.map((c) => (c.id === id ? { ...c, title } : c)));
                  if (user) {
                    void updateCloudConversationMeta(user.uid, id, { title }).catch(console.error);
                  }
                }}
                onTogglePin={(id) => {
                  const target = conversations.find((c) => c.id === id);
                  const nextPinned = target ? !target.pinned : true;
                  setConversations((prev) =>
                    prev.map((c) => (c.id === id ? { ...c, pinned: nextPinned } : c))
                  );
                  if (user) {
                    void updateCloudConversationMeta(user.uid, id, { pinned: nextPinned }).catch(
                      console.error
                    );
                  }
                }}
                onDelete={(id) => {
                  setConversations((prev) => prev.filter((c) => c.id !== id));
                  if (activeConvId === id) setActiveConvId(null);
                  if (user) {
                    void deleteCloudConversation(user.uid, id).catch(console.error);
                  }
                }}
                onOpenConversation={(conv) => {
                  if (conv.mode === 'DOCUMENT_QA') {
                    setReopenedDoc({
                      title: conv.title,
                      question: conv.question,
                      answer: conv.documentAnswer || '',
                    });
                    openWorkspace('documents');
                  } else {
                    setActiveConvId(conv.id);
                    setLastQuestion(conv.question);
                    setLastResponses(conv.responses);
                    setLastEvaluation(conv.evaluation ?? null);
                    setLastDebate(conv.debate ?? null);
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
          <span>Cloud Sync & Multi-Provider Auth Enabled</span>
        </footer>
      </div>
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
