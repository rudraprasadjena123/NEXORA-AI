import { ArrowLeft, Loader2, ShieldCheck } from 'lucide-react';
import { useFirebaseAuth } from './FirebaseProvider';

export type AuthMode = 'login' | 'register' | 'forgot';

interface AuthPagesProps {
  mode: AuthMode;
  onChangeMode: (mode: AuthMode) => void;
  onBackHome: () => void;
  onAuthenticated: () => void;
  onContinueGuest: () => void;
}

export function AuthPages({
  mode,
  onBackHome,
  onAuthenticated,
  onContinueGuest,
}: AuthPagesProps) {
  const { signInWithGoogle, authBusy, authError, clearAuthError } = useFirebaseAuth();

  const handleGoogle = async () => {
    clearAuthError();
    const user = await signInWithGoogle();
    if (user) {
      onAuthenticated();
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#0B1120] text-slate-900 dark:text-slate-100 flex flex-col">
      <header className="h-16 px-4 sm:px-6 lg:px-8 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between">
        <button
          type="button"
          onClick={onBackHome}
          className="inline-flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-50 cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Home
        </button>
        <span
          className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-50"
          style={{ fontFamily: 'var(--font-display)' }}
        >
          NEXORA AI
        </span>
      </header>

      <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
        <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 space-y-6">
          <div className="space-y-1.5">
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
              {mode === 'register' ? 'Create your NEXORA account' : 'Sign in to NEXORA AI'}
            </h1>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Sign in securely with Google to sync your saved comparisons, AI Judge reports, preferences, and usage history across devices.
            </p>
          </div>

          {authError && (
            <div className="rounded-lg border border-red-200 dark:border-red-900/70 bg-red-50 dark:bg-red-950/30 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300">
              {authError}
            </div>
          )}

          <div className="space-y-3">
            <button
              type="button"
              disabled={authBusy}
              onClick={handleGoogle}
              className="w-full h-11 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-sm font-medium transition-colors inline-flex items-center justify-center gap-2.5 cursor-pointer"
            >
              {authBusy ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="currentColor"
                    d="M21.35 11.1h-9.18v2.92h5.27c-.23 1.24-.94 2.29-2 2.99v2.48h3.24c1.89-1.74 2.97-4.3 2.97-7.35 0-.69-.06-1.36-.3-1.04z"
                  />
                  <path
                    fill="currentColor"
                    opacity="0.85"
                    d="M12.17 22c2.7 0 4.96-.89 6.61-2.41l-3.24-2.48c-.9.6-2.05.96-3.37.96-2.59 0-4.79-1.75-5.57-4.1H3.25v2.56A9.99 9.99 0 0 0 12.17 22z"
                  />
                  <path
                    fill="currentColor"
                    opacity="0.7"
                    d="M6.6 13.97a5.98 5.98 0 0 1 0-3.94V7.47H3.25a9.99 9.99 0 0 0 0 9.06l3.35-2.56z"
                  />
                  <path
                    fill="currentColor"
                    opacity="0.9"
                    d="M12.17 5.93c1.47 0 2.79.51 3.83 1.5l2.87-2.87C17.12 2.92 14.86 2 12.17 2A9.99 9.99 0 0 0 3.25 7.47L6.6 10.03c.78-2.35 2.98-4.1 5.57-4.1z"
                  />
                </svg>
              )}
              {authBusy ? 'Signing in...' : 'Continue with Google'}
            </button>

            <button
              type="button"
              onClick={onContinueGuest}
              className="w-full h-10 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium transition-colors cursor-pointer"
            >
              Try AI Arena as Guest
            </button>
          </div>

          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3.5 flex items-start gap-2.5 text-xs text-slate-600 dark:text-slate-400">
            <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            <span>
              Your conversations and preferences are isolated to your verified Google account. Provider API keys remain strictly server-side.
            </span>
          </div>
        </div>
      </main>
    </div>
  );
}
