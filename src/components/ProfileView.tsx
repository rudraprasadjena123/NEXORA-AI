import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  Loader2,
  Moon,
  Monitor,
  ShieldCheck,
  Sun,
  Trash2,
  UserRound,
} from 'lucide-react';
import { ApiError, isRemoteBackendConfigured } from '../lib/apiClient';
import { nexoraApi, type ProviderSettingDto } from '../lib/nexoraApi';
import { deleteAllUserCloudData, updateUserProfilePrefs } from '../lib/firestoreStore';
import { getPlanDefinition, type PlanTier } from '../lib/plans';
import type { MediaUsageState } from './UpgradeModal';

export type ProfileThemePreference = 'light' | 'dark' | 'system';
export type ProfileTaskCategory =
  | 'general'
  | 'coding'
  | 'education'
  | 'writing'
  | 'summarization'
  | 'reasoning';

interface ProfileViewProps {
  userId: string | null;
  displayName: string;
  email: string;
  photoUrl?: string;
  defaultTaskCategory: ProfileTaskCategory;
  themePreference: ProfileThemePreference;
  dailyUsed?: number;
  dailyLimit?: number;
  planTier?: PlanTier;
  mediaUsage?: MediaUsageState;
  onOpenUpgrade?: () => void;
  onUpdateProfile: (next: {
    fullName: string;
    defaultTaskCategory: ProfileTaskCategory;
    theme: ProfileThemePreference;
  }) => void;
  onRequestSignIn: () => void;
  onAccountDeleted: () => void;
}

const TASKS: { value: ProfileTaskCategory; label: string }[] = [
  { value: 'general', label: 'General' },
  { value: 'coding', label: 'Coding' },
  { value: 'reasoning', label: 'Reasoning' },
  { value: 'education', label: 'Education' },
  { value: 'writing', label: 'Writing' },
  { value: 'summarization', label: 'Summarization' },
];

export function ProfileView({
  userId,
  displayName,
  email,
  photoUrl,
  defaultTaskCategory,
  themePreference,
  dailyUsed,
  dailyLimit = 20,
  planTier = 'FREE',
  mediaUsage,
  onOpenUpgrade,
  onUpdateProfile,
  onRequestSignIn,
  onAccountDeleted,
}: ProfileViewProps) {
  const activePlan = getPlanDefinition(planTier);
  const [fullName, setFullName] = useState(displayName);
  const [taskCategory, setTaskCategory] = useState<ProfileTaskCategory>(defaultTaskCategory);
  const [theme, setTheme] = useState<ProfileThemePreference>(themePreference);
  const [quota, setQuota] = useState<{ used: number; limit: number }>(
    dailyUsed !== undefined ? { used: dailyUsed, limit: dailyLimit } : { used: 0, limit: dailyLimit }
  );

  const [savingProfile, setSavingProfile] = useState(false);
  const [profileNotice, setProfileNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const remoteMode = isRemoteBackendConfigured();
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [providerSettings, setProviderSettings] = useState<ProviderSettingDto[]>([]);
  const [encryptionConfigured, setEncryptionConfigured] = useState(true);
  const [byokProvider, setByokProvider] = useState('openai');
  const [byokApiKey, setByokApiKey] = useState('');
  const [byokBaseUrl, setByokBaseUrl] = useState('');
  const [byokSaving, setByokSaving] = useState(false);
  const [byokNotice, setByokNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    setFullName(displayName);
  }, [displayName]);

  useEffect(() => {
    setTaskCategory(defaultTaskCategory);
  }, [defaultTaskCategory]);

  useEffect(() => {
    setTheme(themePreference);
  }, [themePreference]);

  useEffect(() => {
    if (dailyUsed !== undefined) {
      setQuota({ used: dailyUsed, limit: dailyLimit });
      return;
    }
    let active = true;
    nexoraApi
      .getUsageSummary()
      .then((data) => {
        if (active && data && typeof data.dailyUsed === 'number' && typeof data.dailyLimit === 'number') {
          setQuota({ used: data.dailyUsed, limit: data.dailyLimit });
        }
      })
      .catch(() => {
        // Keep current quota display
      });
    return () => {
      active = false;
    };
  }, [dailyUsed, dailyLimit]);

  const refreshProviderSettings = async () => {
    if (!remoteMode || !userId) return;
    try {
      const data = await nexoraApi.listProviderSettings();
      setProviderSettings(data.settings ?? []);
      setEncryptionConfigured(Boolean(data.encryptionConfigured));
    } catch {
      // Non-blocking settings refresh
    }
  };

  useEffect(() => {
    if (remoteMode && userId) {
      void refreshProviderSettings();
    } else {
      setProviderSettings([]);
    }
  }, [remoteMode, userId]);

  const handleSaveByok = async (e: FormEvent) => {
    e.preventDefault();
    setByokNotice(null);
    const trimmedKey = byokApiKey.trim();
    const trimmedUrl = byokBaseUrl.trim();
    if (trimmedUrl && !trimmedUrl.toLowerCase().startsWith('https://')) {
      setByokNotice({ type: 'error', text: 'Custom base URL must start with https://.' });
      return;
    }
    if (!trimmedKey && !trimmedUrl) {
      setByokNotice({ type: 'error', text: 'Enter an API key or HTTPS base URL to save.' });
      return;
    }
    setByokSaving(true);
    try {
      await nexoraApi.upsertProviderSetting(byokProvider, {
        apiKey: trimmedKey || undefined,
        customBaseUrl: trimmedUrl || undefined,
        enabled: true,
      });
      setByokApiKey('');
      setByokBaseUrl('');
      setByokNotice({ type: 'success', text: `Encrypted ${byokProvider} settings saved on server.` });
      await refreshProviderSettings();
    } catch (err) {
      setByokNotice({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Unable to save provider settings.',
      });
    } finally {
      setByokSaving(false);
    }
  };

  const handleDeleteByok = async (providerKey: string) => {
    setByokNotice(null);
    try {
      await nexoraApi.deleteProviderSetting(providerKey);
      setProviderSettings((prev) => prev.filter((s) => s.providerKey !== providerKey));
      setByokNotice({ type: 'success', text: `Removed saved key for ${providerKey}.` });
    } catch (err) {
      setByokNotice({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Unable to remove provider setting.',
      });
    }
  };

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = fullName.trim();
    if (!trimmed) {
      setProfileNotice({ type: 'error', text: 'Display name cannot be empty.' });
      return;
    }

    setSavingProfile(true);
    setProfileNotice(null);
    try {
      if (remoteMode && userId) {
        await nexoraApi.updateProfile({ fullName: trimmed, theme });
      } else if (userId) {
        await updateUserProfilePrefs(userId, {
          displayName: trimmed,
          defaultTaskCategory: taskCategory,
          themePreference: theme,
        });
      }
      onUpdateProfile({
        fullName: trimmed,
        defaultTaskCategory: taskCategory,
        theme,
      });
      setProfileNotice({
        type: 'success',
        text: userId
          ? 'Profile preferences synced to your account.'
          : 'Saved in this browser. Sign in with Google to sync across devices.',
      });
    } catch (err) {
      setProfileNotice({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Could not save profile preferences. Please retry.',
      });
    } finally {
      setSavingProfile(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (deleteConfirmText.trim().toUpperCase() !== 'DELETE') {
      setDeleteError('Type DELETE to confirm account removal.');
      return;
    }
    setDeleting(true);
    setDeleteError(null);
    try {
      if (remoteMode && userId) {
        await nexoraApi.deleteProfile(true);
      } else if (userId) {
        await deleteAllUserCloudData(userId);
      }
      setDeleteModalOpen(false);
      setDeleteConfirmText('');
      onAccountDeleted();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('requires-recent-login')) {
        setDeleteError('For security, please sign out and sign back in with Google before deleting your account.');
      } else {
        setDeleteError(err instanceof ApiError ? err.message : 'Could not delete account right now. Please try again.');
      }
    } finally {
      setDeleting(false);
    }
  };

  const quotaPct = Math.min(100, Math.round((quota.used / Math.max(1, quota.limit)) * 100));

  return (
    <div className="space-y-8">
      <div className="border-b border-slate-200 dark:border-slate-800 pb-4 space-y-1">
        <p className="text-sm font-medium text-indigo-600 dark:text-indigo-400">
          Account & Workspace Preferences
        </p>
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
          Profile Settings
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Manage your display name, default Smart Router task, theme preference, and daily quota.
        </p>
      </div>

      {!userId && (
        <div className="rounded-lg border border-indigo-200 dark:border-indigo-900/70 bg-indigo-50/70 dark:bg-indigo-950/25 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs text-indigo-900 dark:text-indigo-200">
            You are browsing as a guest. Sign in with Google to sync your profile, conversations, and usage history to the cloud.
          </div>
          <button
            type="button"
            onClick={onRequestSignIn}
            className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white shrink-0 cursor-pointer"
          >
            Sign in with Google
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Profile Form */}
        <form
          onSubmit={handleSaveProfile}
          className="lg:col-span-7 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-6 space-y-5"
        >
          <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <div className="flex items-center gap-2.5">
              {photoUrl ? (
                <img
                  src={photoUrl}
                  alt={displayName}
                  referrerPolicy="no-referrer"
                  className="w-8 h-8 rounded-full border border-slate-200 dark:border-slate-700"
                />
              ) : (
                <UserRound className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              )}
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                General Profile
              </h2>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="profile-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Display Name
              </label>
              <input
                id="profile-name"
                type="text"
                maxLength={120}
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="w-full h-10 px-3 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="profile-email" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Account Email
              </label>
              <input
                id="profile-email"
                type="email"
                value={email}
                readOnly
                className="w-full h-10 px-3 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-500 dark:text-slate-400 cursor-not-allowed"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="profile-task" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Default Task Category (AI Arena)
            </label>
            <select
              id="profile-task"
              value={taskCategory}
              onChange={(e) => setTaskCategory(e.target.value as ProfileTaskCategory)}
              className="w-full sm:w-64 h-10 px-3 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            >
              {TASKS.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-2">
            <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Theme Preference
            </span>
            <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
              {(
                [
                  { value: 'light', label: 'Light', icon: Sun },
                  { value: 'dark', label: 'Dark', icon: Moon },
                  { value: 'system', label: 'System', icon: Monitor },
                ] as const
              ).map(({ value, label, icon: Icon }) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setTheme(value)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                    theme === value
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {label}
                </button>
              ))}
            </div>
          </div>

          {profileNotice && (
            <div
              className={`rounded-lg border px-3.5 py-2.5 text-xs flex items-start gap-2 ${
                profileNotice.type === 'success'
                  ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
                  : 'border-red-200 dark:border-red-900/70 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300'
              }`}
            >
              {profileNotice.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <span>{profileNotice.text}</span>
            </div>
          )}

          <div className="flex items-center justify-end pt-1">
            <button
              type="submit"
              disabled={savingProfile}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white transition-colors cursor-pointer"
            >
              {savingProfile && <Loader2 className="w-4 h-4 animate-spin" />}
              Save Changes
            </button>
          </div>
        </form>

        {/* Plan & Quota Card */}
        <section className="lg:col-span-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-6 space-y-5">
          <div className="border-b border-slate-200 dark:border-slate-800 pb-3">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Plan & Daily Quota
            </h2>
          </div>

          <dl className="space-y-3 text-sm">
            <div className="flex items-center justify-between gap-2">
              <dt className="text-slate-500 dark:text-slate-400">Active Plan</dt>
              <dd className="font-semibold text-slate-900 dark:text-slate-100">
                {activePlan.name} ({activePlan.priceLabel} / {activePlan.tier === 'PRO' ? 'mo' : 'forever'})
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-slate-500 dark:text-slate-400">Sync Status</dt>
              <dd className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                {userId
                  ? remoteMode
                    ? 'Spring Boot + MySQL'
                    : 'Cloud Synced (Firestore)'
                  : 'Guest (Browser Only)'}
              </dd>
            </div>
          </dl>

          <div className="space-y-2 pt-1">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-600 dark:text-slate-400">Daily Requests Used</span>
              <span className="font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {quota.used} / {quota.limit}
              </span>
            </div>
            <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-indigo-600 dark:bg-indigo-400 transition-all"
                style={{ width: `${quotaPct}%` }}
              />
            </div>
            {mediaUsage && (
              <div className="grid grid-cols-3 gap-2 pt-2 text-[11px]">
                <div className="rounded border border-slate-200 dark:border-slate-800 p-2 text-center">
                  <div className="text-slate-500 dark:text-slate-400">TTS</div>
                  <div className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                    {mediaUsage.ttsUsed}/{mediaUsage.ttsLimit}
                  </div>
                </div>
                <div className="rounded border border-slate-200 dark:border-slate-800 p-2 text-center">
                  <div className="text-slate-500 dark:text-slate-400">STT</div>
                  <div className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                    {mediaUsage.transcribeUsed}/{mediaUsage.transcribeLimit}
                  </div>
                </div>
                <div className="rounded border border-slate-200 dark:border-slate-800 p-2 text-center">
                  <div className="text-slate-500 dark:text-slate-400">Vision</div>
                  <div className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                    {mediaUsage.visionUsed}/{mediaUsage.visionLimit}
                  </div>
                </div>
              </div>
            )}
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Quotas reset daily at midnight UTC. Upgrade or switch plans anytime.
            </p>
            {onOpenUpgrade && (
              <button
                type="button"
                onClick={onOpenUpgrade}
                className="w-full mt-2 py-2.5 px-4 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white transition-colors cursor-pointer"
              >
                {planTier === 'PRO' ? 'Manage Plan (Pro ₹20/mo)' : 'Upgrade to Pro (₹20/month)'}
              </button>
            )}
          </div>
        </section>
      </div>

      {/* BYOK Encrypted Provider Keys (Spring Boot production backend) */}
      {remoteMode && userId && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-6 space-y-4">
          <div className="flex items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
            <KeyRound className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Bring Your Own Provider Keys (Encrypted)
            </h2>
          </div>
          {!encryptionConfigured && (
            <p className="text-xs text-amber-700 dark:text-amber-400">
              Server-side key encryption is not configured yet. Contact your administrator before storing API keys.
            </p>
          )}
          <form onSubmit={handleSaveByok} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div className="md:col-span-2 space-y-1">
              <label htmlFor="byok-provider" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                Provider
              </label>
              <select
                id="byok-provider"
                value={byokProvider}
                onChange={(e) => setByokProvider(e.target.value)}
                className="w-full h-9 px-2.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              >
                <option value="openai">OpenAI</option>
                <option value="anthropic">Anthropic</option>
                <option value="gemini">Gemini</option>
                <option value="groq">Groq</option>
                <option value="openrouter">OpenRouter</option>
              </select>
            </div>
            <div className="md:col-span-4 space-y-1">
              <label htmlFor="byok-key" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                API Key (write-only)
              </label>
              <input
                id="byok-key"
                type="password"
                autoComplete="off"
                value={byokApiKey}
                onChange={(e) => setByokApiKey(e.target.value)}
                placeholder="sk-..."
                className="w-full h-9 px-3 text-xs font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-500 dark:placeholder:text-slate-400"
              />
            </div>
            <div className="md:col-span-4 space-y-1">
              <label htmlFor="byok-url" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                Custom HTTPS Base URL (optional)
              </label>
              <input
                id="byok-url"
                type="url"
                value={byokBaseUrl}
                onChange={(e) => setByokBaseUrl(e.target.value)}
                placeholder="https://api.example.com/v1"
                className="w-full h-9 px-3 text-xs font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-500 dark:placeholder:text-slate-400"
              />
            </div>
            <div className="md:col-span-2">
              <button
                type="submit"
                disabled={byokSaving || !encryptionConfigured}
                className="w-full h-9 px-3 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white cursor-pointer"
              >
                {byokSaving ? 'Saving...' : 'Save Key'}
              </button>
            </div>
          </form>
          {byokNotice && (
            <p className={`text-xs ${byokNotice.type === 'success' ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
              {byokNotice.text}
            </p>
          )}
          {providerSettings.length > 0 && (
            <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-md border border-slate-200 dark:border-slate-800">
              {providerSettings.map((s) => (
                <div key={s.providerKey} className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <span className="font-semibold text-slate-900 dark:text-slate-100">{s.displayName}</span>
                    <span className="ml-2 font-mono text-slate-500 dark:text-slate-400">
                      {s.hasApiKey ? `••••${s.apiKeyLast4 ?? '****'} (v${s.keyVersion})` : 'No key stored'}
                    </span>
                    {s.customBaseUrl && (
                      <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">{s.customBaseUrl}</div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDeleteByok(s.providerKey)}
                    className="p-1.5 rounded text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer shrink-0"
                    aria-label={`Remove ${s.displayName} key`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Authentication Security */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-6 flex items-start gap-3">
        <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Authentication & Privacy
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
            {userId
              ? remoteMode
                ? 'Your sign-in is verified by Firebase ID tokens on the Spring Boot backend. Conversations, documents, and encrypted provider keys in MySQL are isolated to your account ID.'
                : 'Your sign-in and password security are managed by your Google account. Every conversation and usage log in Firestore is locked exclusively to your verified account ID.'
              : 'Sign in with Google to enable cloud account protection and private cross-device history.'}
          </p>
        </div>
      </section>

      {/* Danger Zone */}
      <section className="rounded-lg border border-red-200 dark:border-red-900/70 bg-white dark:bg-slate-900/70 p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-red-700 dark:text-red-400">
            {userId ? 'Delete Account & Cloud Data' : 'Clear Local Session'}
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            {userId
              ? remoteMode
                ? 'Removes your profile, conversations, documents, and provider keys from MySQL and permanently blocks re-provisioning.'
                : 'Permanently deletes your profile, saved conversations, and usage logs from Firestore and removes your sign-in account.'
              : 'Clears all saved guest conversations and preferences from this browser.'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setDeleteError(null);
            setDeleteConfirmText('');
            setDeleteModalOpen(true);
          }}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 shrink-0 cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5" />
          {userId ? 'Delete Account' : 'Clear Data'}
        </button>
      </section>

      {deleteModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-account-title"
        >
          <div className="w-full max-w-md rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-lg">
            <div className="space-y-1">
              <h3 id="delete-account-title" className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {userId ? 'Confirm Account Deletion' : 'Clear Local Session Data'}
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                This action cannot be undone. Type <strong className="font-mono text-slate-900 dark:text-slate-100">DELETE</strong> below to proceed.
              </p>
            </div>
            <input
              type="text"
              value={deleteConfirmText}
              onChange={(e) => setDeleteConfirmText(e.target.value)}
              placeholder="DELETE"
              className="w-full h-10 px-3 text-sm font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />
            {deleteError && (
              <p className="text-xs text-red-600 dark:text-red-400">{deleteError}</p>
            )}
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeleteModalOpen(false)}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                disabled={deleting}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white cursor-pointer"
              >
                {deleting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Delete Permanently
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
