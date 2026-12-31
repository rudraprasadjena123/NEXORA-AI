import { useEffect, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  ShieldCheck,
} from 'lucide-react';
import { useFirebaseAuth, type SocialProviderKey } from './FirebaseProvider';

export type AuthMode = 'login' | 'register' | 'forgot';

interface AuthPagesProps {
  mode: AuthMode;
  onChangeMode: (mode: AuthMode) => void;
  onBackHome: () => void;
  onAuthenticated: () => void;
  onContinueGuest: () => void;
}

const RESET_COOLDOWN_SECONDS = 60;

export function AuthPages({
  mode,
  onChangeMode,
  onBackHome,
  onAuthenticated,
  onContinueGuest,
}: AuthPagesProps) {
  const {
    signInWithSocial,
    signInWithEmail,
    registerWithEmail,
    sendPasswordReset,
    authBusy,
    authError,
    authNotice,
    clearAuthError,
    clearAuthNotice,
  } = useFirebaseAuth();

  const [activeSocial, setActiveSocial] = useState<SocialProviderKey | null>(null);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [resetSecondsLeft, setResetSecondsLeft] = useState(0);

  const clearFeedback = () => {
    setLocalError(null);
    clearAuthError();
    clearAuthNotice();
  };

  // Password reset resend countdown timer
  const isResetCountingDown = mode === 'forgot' && resetSecondsLeft > 0;
  useEffect(() => {
    if (!isResetCountingDown) return;
    const timer = window.setInterval(() => {
      setResetSecondsLeft((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isResetCountingDown]);

  const handleSocial = async (provider: SocialProviderKey) => {
    clearFeedback();
    setActiveSocial(provider);
    try {
      const user = await signInWithSocial(provider);
      if (user) {
        onAuthenticated();
      }
    } finally {
      setActiveSocial(null);
    }
  };

  const handleEmailSubmit = async (e: FormEvent) => {
    e.preventDefault();
    clearFeedback();

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !/^\S+@\S+\.\S+$/.test(trimmedEmail)) {
      setLocalError('Enter a valid email address (for example, name@example.com).');
      return;
    }

    if (mode === 'forgot') {
      if (resetSecondsLeft > 0) return;
      const sent = await sendPasswordReset(trimmedEmail);
      if (sent) {
        setResetSecondsLeft(RESET_COOLDOWN_SECONDS);
      }
      return;
    }

    if (password.length < 6) {
      setLocalError('Password must be at least 6 characters.');
      return;
    }

    if (mode === 'register') {
      if (!fullName.trim()) {
        setLocalError('Enter your full name to create an account.');
        return;
      }
      if (password !== confirmPassword) {
        setLocalError('Passwords do not match.');
        return;
      }
      const user = await registerWithEmail(fullName, trimmedEmail, password);
      if (user) {
        onAuthenticated();
      }
      return;
    }

    const user = await signInWithEmail(trimmedEmail, password);
    if (user) {
      onAuthenticated();
    }
  };

  const displayedError = localError || authError;

  const heading =
    mode === 'register'
      ? 'Create your NEXORA account'
      : mode === 'forgot'
      ? 'Reset your password'
      : 'Sign in to NEXORA AI';

  const subtitle =
    mode === 'register'
      ? 'Create an account to save comparisons, AI Judge reports, and usage history.'
      : mode === 'forgot'
      ? 'Enter your email address and we will send you a password reset link.'
      : 'Access your saved comparisons, AI Judge reports, and synced preferences.';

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
        <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 space-y-5">
          <div className="space-y-1.5">
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
              {heading}
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">{subtitle}</p>
          </div>

          {/* Email Mode Tabs (Log In / Register) */}
          {mode !== 'forgot' && (
            <div className="flex items-center gap-4 border-b border-slate-200 dark:border-slate-800 text-xs font-medium">
              <button
                type="button"
                onClick={() => {
                  clearFeedback();
                  onChangeMode('login');
                }}
                className={`pb-2.5 border-b-2 transition-colors cursor-pointer ${
                  mode === 'login'
                    ? 'border-indigo-600 text-indigo-600 dark:text-indigo-400'
                    : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                Log In
              </button>
              <button
                type="button"
                onClick={() => {
                  clearFeedback();
                  onChangeMode('register');
                }}
                className={`pb-2.5 border-b-2 transition-colors cursor-pointer ${
                  mode === 'register'
                    ? 'border-indigo-600 text-indigo-600 dark:text-indigo-400'
                    : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                Create Account
              </button>
            </div>
          )}

          {displayedError && (
            <div className="rounded-lg border border-red-200 dark:border-red-900/70 bg-red-50 dark:bg-red-950/30 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300 leading-relaxed">
              {displayedError}
            </div>
          )}

          {authNotice && (
            <div className="rounded-lg border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50 dark:bg-emerald-950/30 px-3.5 py-2.5 text-xs text-emerald-700 dark:text-emerald-300 flex items-start gap-2 leading-relaxed">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{authNotice}</span>
            </div>
          )}

          {/* Email / Password Form */}
          <form onSubmit={handleEmailSubmit} className="space-y-3.5">
            {mode === 'register' && (
              <div className="space-y-1">
                <label htmlFor="auth-fullname" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Full Name
                </label>
                <input
                  id="auth-fullname"
                  type="text"
                  autoComplete="name"
                  maxLength={120}
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Your full name"
                  className="w-full h-10 px-3 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
                />
              </div>
            )}

            <div className="space-y-1">
              <label htmlFor="auth-email" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Email Address
              </label>
              <input
                id="auth-email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (resetSecondsLeft > 0) {
                    setResetSecondsLeft(0);
                  }
                }}
                placeholder="you@example.com"
                className="w-full h-10 px-3 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
              />
              {mode === 'forgot' && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Works only for Email &amp; Password accounts. Google and GitHub accounts do not have a password to reset.
                </p>
              )}
            </div>

            {mode !== 'forgot' && (
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label htmlFor="auth-password" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Password
                  </label>
                  {mode === 'login' && (
                    <button
                      type="button"
                      onClick={() => {
                        clearFeedback();
                        onChangeMode('forgot');
                      }}
                      className="text-[11px] font-medium text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                    >
                      Forgot password?
                    </button>
                  )}
                </div>
                <div className="relative">
                  <input
                    id="auth-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                    required
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="At least 6 characters"
                    className="w-full h-10 pl-3 pr-10 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute inset-y-0 right-0 px-3 flex items-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            )}

            {mode === 'register' && (
              <div className="space-y-1">
                <label htmlFor="auth-confirm-password" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Confirm Password
                </label>
                <input
                  id="auth-confirm-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  minLength={6}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter your password"
                  className="w-full h-10 px-3 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={authBusy || (mode === 'forgot' && resetSecondsLeft > 0)}
              className="w-full h-10 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 disabled:cursor-not-allowed text-white text-sm font-medium transition-colors inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              {authBusy && !activeSocial ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
              {mode === 'register'
                ? 'Create Account'
                : mode === 'forgot'
                ? resetSecondsLeft > 0
                  ? `Resend Reset Link in ${resetSecondsLeft}s`
                  : 'Send Reset Link'
                : 'Log In'}
            </button>

            {mode === 'forgot' && (
              <button
                type="button"
                onClick={() => {
                  clearFeedback();
                  onChangeMode('login');
                }}
                className="w-full text-center text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 cursor-pointer"
              >
                Back to Log In
              </button>
            )}
          </form>

          {/* Divider */}
          <div className="relative py-1">
            <div className="absolute inset-0 flex items-center" aria-hidden="true">
              <div className="w-full border-t border-slate-200 dark:border-slate-800" />
            </div>
            <div className="relative flex justify-center">
              <span className="bg-white dark:bg-slate-900 px-3 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Or continue with
              </span>
            </div>
          </div>

          {/* Free Social OAuth Providers: Google & GitHub */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              disabled={authBusy}
              onClick={() => handleSocial('google')}
              className="h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 text-slate-800 dark:text-slate-100 text-xs font-medium transition-colors inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              {activeSocial === 'google' ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#4285F4"
                    d="M21.35 11.1h-9.18v2.92h5.27c-.23 1.24-.94 2.29-2 2.99v2.48h3.24c1.89-1.74 2.97-4.3 2.97-7.35 0-.69-.06-1.36-.3-1.04z"
                  />
                  <path
                    fill="#34A853"
                    d="M12.17 22c2.7 0 4.96-.89 6.61-2.41l-3.24-2.48c-.9.6-2.05.96-3.37.96-2.59 0-4.79-1.75-5.57-4.1H3.25v2.56A9.99 9.99 0 0 0 12.17 22z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M6.6 13.97a5.98 5.98 0 0 1 0-3.94V7.47H3.25a9.99 9.99 0 0 0 0 9.06l3.35-2.56z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12.17 5.93c1.47 0 2.79.51 3.83 1.5l2.87-2.87C17.12 2.92 14.86 2 12.17 2A9.99 9.99 0 0 0 3.25 7.47L6.6 10.03c.78-2.35 2.98-4.1 5.57-4.1z"
                  />
                </svg>
              )}
              Google
            </button>

            <button
              type="button"
              disabled={authBusy}
              onClick={() => handleSocial('github')}
              className="h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 text-slate-800 dark:text-slate-100 text-xs font-medium transition-colors inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              {activeSocial === 'github' ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z" />
                </svg>
              )}
              GitHub
            </button>
          </div>

          <button
            type="button"
            onClick={onContinueGuest}
            className="w-full h-10 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium transition-colors cursor-pointer"
          >
            Try AI Arena as Guest
          </button>

          <div className="flex items-start gap-2 pt-2 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400">
            <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            <span>
              Your conversations, AI Judge reports, and usage logs are isolated to your account and synced securely with Firebase.
            </span>
          </div>
        </div>
      </main>
    </div>
  );
}
