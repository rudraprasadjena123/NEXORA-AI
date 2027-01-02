import { useEffect, useState } from 'react';
import { Check, Crown, History, Loader2, ShieldCheck, Sparkles, X } from 'lucide-react';
import { ORDERED_PLANS, type PlanTier } from '../lib/plans';
import { nexoraApi } from '../lib/nexoraApi';
import { ApiError } from '../lib/apiClient';
import {
  listCloudSubscriptionHistory,
  persistBillingSyncToFirestore,
  type StoredSubscriptionHistoryRecord,
} from '../lib/firestoreStore';

export interface MediaUsageState {
  ttsUsed: number;
  ttsLimit: number;
  transcribeUsed: number;
  transcribeLimit: number;
  visionUsed: number;
  visionLimit: number;
  visualUsed?: number;
  visualLimit?: number;
  imageGenUsed?: number;
  imageGenLimit?: number;
}

export interface SubscriptionInfo {
  mode?: 'demo' | 'razorpay';
  status?: 'ACTIVE' | 'CANCELLED' | 'EXPIRED';
  paymentId: string;
  orderId: string;
  activatedAt: string;
  expiresAt: string;
  cancelledAt?: string;
  amountInr: number;
}

interface RazorpayHandlerResponse {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

interface RazorpayOptions {
  key: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  order_id: string;
  prefill?: { name?: string; email?: string };
  theme?: { color?: string };
  handler: (response: RazorpayHandlerResponse) => void;
  modal?: { ondismiss?: () => void };
}

interface RazorpayInstance {
  open: () => void;
  on: (event: string, cb: (res: { error?: { description?: string } }) => void) => void;
}

declare global {
  interface Window {
    Razorpay?: new (options: RazorpayOptions) => RazorpayInstance;
  }
}

function loadRazorpayScript(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (window.Razorpay) return Promise.resolve(true);
  return new Promise((resolve) => {
    const existing = document.querySelector('script[src="https://checkout.razorpay.com/v1/checkout.js"]');
    if (existing) {
      existing.addEventListener('load', () => resolve(Boolean(window.Razorpay)), { once: true });
      existing.addEventListener('error', () => resolve(false), { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve(Boolean(window.Razorpay));
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

function formatDateLabel(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

interface UpgradeModalProps {
  open: boolean;
  currentTier: PlanTier;
  billingMode?: string;
  subscriptionStatus?: 'FREE' | 'ACTIVE' | 'CANCELLED' | 'EXPIRED';
  demoUsed?: boolean;
  razorpayConfigured?: boolean;
  razorpayMode?: 'unconfigured' | 'test' | 'live' | 'invalid-prefix';
  webhookConfigured?: boolean;
  subscription?: SubscriptionInfo | null;
  history?: StoredSubscriptionHistoryRecord[];
  userId?: string | null;
  userName?: string;
  userEmail?: string;
  onClose: () => void;
  onPlanChanged: (next: {
    tier: PlanTier;
    billingMode: string;
    subscriptionStatus?: 'FREE' | 'ACTIVE' | 'CANCELLED' | 'EXPIRED';
    demoUsed?: boolean;
    subscription?: SubscriptionInfo | null;
    history?: StoredSubscriptionHistoryRecord[];
    dailyUsed?: number;
    dailyLimit?: number;
    mediaUsage?: MediaUsageState;
    message?: string;
  }) => void;
}

export function UpgradeModal({
  open,
  currentTier,
  billingMode = 'free',
  subscriptionStatus = 'FREE',
  demoUsed = false,
  razorpayConfigured = false,
  razorpayMode = 'unconfigured',
  webhookConfigured = false,
  subscription = null,
  history = [],
  userId = null,
  userName,
  userEmail,
  onClose,
  onPlanChanged,
}: UpgradeModalProps) {
  const [loading, setLoading] = useState<'demo' | 'razorpay' | 'cancel' | 'verify' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cloudHistory, setCloudHistory] = useState<StoredSubscriptionHistoryRecord[]>([]);
  const [showHistory, setShowHistory] = useState(false);

  useEffect(() => {
    if (!open || !userId) {
      setCloudHistory([]);
      return;
    }
    let active = true;
    listCloudSubscriptionHistory(userId)
      .then((records) => {
        if (active) setCloudHistory(records);
      })
      .catch(() => {
        // Non-blocking: backend history remains available
      });
    return () => {
      active = false;
    };
  }, [open, userId, history.length]);

  if (!open) return null;

  const isAuthenticated = Boolean(userId);
  const isProActive = currentTier === 'PRO' && subscriptionStatus !== 'EXPIRED' && subscriptionStatus !== 'CANCELLED';
  const displayedHistory = cloudHistory.length > 0 ? cloudHistory : history;

  const handleDemoActivate = async () => {
    if (!isAuthenticated) {
      setError('Please sign in first to activate your one-time 30-day free Demo Pro access.');
      return;
    }
    setLoading('demo');
    setError(null);
    setNotice(null);
    try {
      const res = await nexoraApi.activateDemoPro();
      if (res.firestoreSync && userId) {
        await persistBillingSyncToFirestore(userId, res.firestoreSync).catch(() => {
          // Backend remains authoritative even if Firestore write fails offline
        });
        listCloudSubscriptionHistory(userId)
          .then((records) => setCloudHistory(records))
          .catch(() => {});
      }
      onPlanChanged({
        tier: res.currentTier,
        billingMode: res.billingMode,
        subscriptionStatus: res.subscriptionStatus,
        demoUsed: res.demoUsed,
        subscription: res.subscription ?? null,
        history: res.history ?? [],
        dailyUsed: res.usage?.used,
        dailyLimit: res.usage?.limit,
        mediaUsage: res.mediaUsage,
        message: res.message,
      });
      setNotice(
        res.message || 'Success! Your Pro access is now active for 30 days. No money was charged.'
      );
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Unable to activate 30-day Demo Pro right now.'
      );
    } finally {
      setLoading(null);
    }
  };

  const handleRazorpayUpgrade = async () => {
    if (!isAuthenticated) {
      setError('Please sign in first before starting a ₹20 INR Razorpay payment.');
      return;
    }
    setLoading('razorpay');
    setError(null);
    setNotice(null);
    try {
      const res = await nexoraApi.upgradeToPro('razorpay');
      if (res.checkoutRequired && res.orderId && res.keyId) {
        const sdkLoaded = await loadRazorpayScript();
        if (!sdkLoaded || !window.Razorpay) {
          setError('Unable to load Razorpay Checkout. Check your connection and disable script blockers.');
          setLoading(null);
          return;
        }
        const rzp = new window.Razorpay({
          key: res.keyId,
          amount: res.amountPaise ?? 2000,
          currency: res.currency ?? 'INR',
          name: 'NEXORA AI',
          description: 'Pro Subscription — ₹20 / month (INR)',
          order_id: res.orderId,
          prefill: {
            ...(userName ? { name: userName } : {}),
            ...(userEmail && userEmail !== 'Not signed in' ? { email: userEmail } : {}),
          },
          theme: { color: '#4f46e5' },
          modal: {
            ondismiss: () => {
              setLoading(null);
            },
          },
          handler: (payment) => {
            setLoading('verify');
            nexoraApi
              .verifyProPayment({
                razorpay_order_id: payment.razorpay_order_id,
                razorpay_payment_id: payment.razorpay_payment_id,
                razorpay_signature: payment.razorpay_signature,
              })
              .then(async (verified) => {
                if (verified.firestoreSync && userId) {
                  await persistBillingSyncToFirestore(userId, verified.firestoreSync).catch(() => {});
                  listCloudSubscriptionHistory(userId)
                    .then((records) => setCloudHistory(records))
                    .catch(() => {});
                }
                onPlanChanged({
                  tier: verified.currentTier,
                  billingMode: verified.billingMode,
                  subscriptionStatus: verified.subscriptionStatus ?? 'ACTIVE',
                  demoUsed: verified.demoUsed,
                  subscription: verified.subscription ?? null,
                  history: verified.history ?? [],
                  dailyUsed: verified.usage?.used,
                  dailyLimit: verified.usage?.limit,
                  mediaUsage: verified.mediaUsage,
                  message: verified.message,
                });
                setNotice(
                  verified.message || 'Payment of ₹20 INR verified! Pro subscription is now active for 30 days.'
                );
              })
              .catch((verifyErr) => {
                setError(
                  verifyErr instanceof ApiError
                    ? verifyErr.message
                    : 'Payment received, but server verification failed. Pro was not activated.'
                );
              })
              .finally(() => {
                setLoading(null);
              });
          },
        });
        rzp.on('payment.failed', (failEvt) => {
          setError(failEvt?.error?.description || 'Payment failed or was cancelled.');
          setLoading(null);
        });
        rzp.open();
        return;
      }

      setError(res.message || 'Razorpay checkout could not be initialized.');
      setLoading(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to start Razorpay checkout right now.');
      setLoading(null);
    }
  };

  const handleCancelSubscription = async () => {
    if (!isAuthenticated) {
      setError('Please sign in first to cancel your subscription.');
      return;
    }
    setLoading('cancel');
    setError(null);
    setNotice(null);
    try {
      const res = await nexoraApi.cancelSubscription();
      if (res.firestoreSync && userId) {
        await persistBillingSyncToFirestore(userId, res.firestoreSync).catch(() => {});
        listCloudSubscriptionHistory(userId)
          .then((records) => setCloudHistory(records))
          .catch(() => {});
      }
      onPlanChanged({
        tier: 'FREE',
        billingMode: res.billingMode ?? 'free',
        subscriptionStatus: res.subscriptionStatus ?? 'CANCELLED',
        demoUsed: res.demoUsed,
        subscription: res.subscription ?? null,
        history: res.history ?? [],
        dailyUsed: res.usage?.used,
        dailyLimit: res.usage?.limit,
        mediaUsage: res.mediaUsage,
        message: res.message,
      });
      setNotice(res.message || 'Subscription cancelled. Your account is now on the Free plan (₹0/month).');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to cancel subscription right now.');
    } finally {
      setLoading(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="upgrade-modal-title"
    >
      <div className="w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl">
        <div className="sticky top-0 z-10 flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div>
            <h2 id="upgrade-modal-title" className="text-lg font-semibold text-slate-900 dark:text-slate-50">
              Choose Your Plan
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Free forever (₹0) or Pro (₹20/month INR) — activate via one-time 30-day Demo Mode or verified Razorpay Checkout.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            aria-label="Close plans dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          {!isAuthenticated && (
            <div className="rounded-lg border border-amber-200 dark:border-amber-900/70 bg-amber-50 dark:bg-amber-950/30 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-300">
              Sign in to activate the one-time 30-day free Demo Pro trial or complete a ₹20 INR Razorpay payment. Subscription status is strictly verified by the server for your account.
            </div>
          )}

          {subscriptionStatus === 'EXPIRED' && (
            <div className="rounded-lg border border-amber-200 dark:border-amber-900/70 bg-amber-50 dark:bg-amber-950/30 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-300">
              Your previous Pro access has expired{subscription?.expiresAt ? ` (${formatDateLabel(subscription.expiresAt)})` : ''}. Your account is currently on the Free plan (₹0).
            </div>
          )}

          {subscriptionStatus === 'CANCELLED' && (
            <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 px-4 py-2.5 text-xs text-slate-700 dark:text-slate-300">
              Your previous Pro subscription was cancelled{subscription?.cancelledAt ? ` on ${formatDateLabel(subscription.cancelledAt)}` : ''}. You are currently on the Free plan (₹0).
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {ORDERED_PLANS.map((plan) => {
              const isPro = plan.tier === 'PRO';
              const isCurrent = isPro ? isProActive : !isProActive;
              return (
                <div
                  key={plan.tier}
                  className={`rounded-xl border p-5 flex flex-col justify-between gap-5 ${
                    isPro
                      ? 'border-indigo-500 bg-indigo-50/40 dark:bg-indigo-950/25'
                      : 'border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/40'
                  }`}
                >
                  <div className="space-y-4">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          {isPro && <Crown className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />}
                          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-50">
                            {plan.name}
                          </h3>
                        </div>
                        <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                          {plan.tagline}
                        </p>
                      </div>
                      {isCurrent && (
                        <span className="px-2 py-0.5 text-[11px] font-medium rounded border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 shrink-0">
                          {isPro
                            ? billingMode === 'demo'
                              ? 'Demo Active'
                              : 'Pro Active'
                            : 'Active'}
                        </span>
                      )}
                    </div>

                    <div className="flex items-baseline gap-1.5">
                      <span className="text-3xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">
                        {plan.priceLabel}
                      </span>
                      <span className="text-xs text-slate-600 dark:text-slate-400">
                        {plan.cadenceLabel}
                      </span>
                    </div>

                    <ul className="space-y-2 text-xs text-slate-700 dark:text-slate-300">
                      {plan.highlights.map((item) => (
                        <li key={item} className="flex items-start gap-2">
                          <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                          <span>{item}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  {isPro ? (
                    isProActive ? (
                      <div className="space-y-2.5">
                        <div className="w-full py-2.5 px-4 text-xs font-medium text-center rounded-lg border border-indigo-300 dark:border-indigo-800 bg-indigo-50/70 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-200">
                          {billingMode === 'razorpay'
                            ? 'Pro Active via Razorpay (₹20/mo)'
                            : 'Pro Demo Active (30 Days · ₹0)'}
                        </div>
                        {subscription && (
                          <div className="text-[11px] font-mono text-slate-600 dark:text-slate-400 text-center space-y-0.5">
                            <div>
                              Valid until {formatDateLabel(subscription.expiresAt)}
                            </div>
                            <div className="truncate" title={subscription.paymentId}>
                              Ref: {subscription.paymentId}
                            </div>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {/* Payment Mode 1: One-Time 30-Day DEMO MODE */}
                        <button
                          type="button"
                          onClick={() => void handleDemoActivate()}
                          disabled={loading !== null || demoUsed || !isAuthenticated}
                          className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 text-xs font-semibold rounded-lg border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-900 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 disabled:opacity-55 text-indigo-700 dark:text-indigo-300 transition-colors cursor-pointer"
                        >
                          {loading === 'demo' ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Sparkles className="w-3.5 h-3.5" />
                          )}
                          {demoUsed
                            ? 'Demo Trial Already Used'
                            : 'Try 30-Day Demo Mode (₹0)'}
                        </button>

                        {/* Payment Mode 2: Real RAZORPAY MODE */}
                        <button
                          type="button"
                          onClick={() => void handleRazorpayUpgrade()}
                          disabled={loading !== null || !isAuthenticated}
                          className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-55 text-white transition-colors cursor-pointer"
                        >
                          {(loading === 'razorpay' || loading === 'verify') && (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          )}
                          {loading === 'verify'
                            ? 'Verifying ₹20 Payment...'
                            : razorpayConfigured
                            ? 'Pay ₹20 / month (Razorpay)'
                            : 'Pay ₹20 / month (Setup Required)'}
                        </button>
                      </div>
                    )
                  ) : isCurrent ? (
                    <button
                      type="button"
                      disabled
                      className="w-full py-2.5 px-4 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400 opacity-85"
                    >
                      Current Free Plan (₹0)
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleCancelSubscription()}
                      disabled={loading !== null}
                      className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-60 transition-colors cursor-pointer"
                    >
                      {loading === 'cancel' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      Cancel Pro &amp; Switch to Free (₹0)
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-4 space-y-2 text-xs text-slate-600 dark:text-slate-400">
            <div className="flex items-start gap-2.5">
              <ShieldCheck className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
              <div className="space-y-1.5">
                <p>
                  <strong className="text-slate-800 dark:text-slate-200">Demo Mode:</strong>{' '}
                  Each signed-in account can activate one free 30-day Pro demonstration with no payment and no Razorpay popup. Expiration and activation history are stored in Firestore and enforced by the backend.
                </p>
                {razorpayConfigured ? (
                  razorpayMode === 'invalid-prefix' ? (
                    <p className="text-amber-800 dark:text-amber-300">
                      <strong>RAZORPAY_KEY_ID format looks invalid.</strong> Use a key starting with <code className="font-mono">rzp_test_</code> or <code className="font-mono">rzp_live_</code> paired with its matching <code className="font-mono">RAZORPAY_KEY_SECRET</code>.
                    </p>
                  ) : (
                    <p>
                      <strong className="text-slate-800 dark:text-slate-200">
                        {razorpayMode === 'live'
                          ? 'Razorpay Live Mode (₹20 INR):'
                          : 'Razorpay Test Mode (₹20 INR):'}
                      </strong>{' '}
                      Supports UPI, cards, and netbanking. Every order is bound to your account, verified on the backend with HMAC-SHA256, and deduplicated safely on webhooks.
                      {!webhookConfigured && (
                        <span className="block text-amber-700 dark:text-amber-300 mt-1">
                          Optional: add <code className="font-mono">RAZORPAY_WEBHOOK_SECRET</code> in Settings &gt; Secrets to enable webhook verification (<code className="font-mono">/api/v1/plans/webhook</code>).
                        </span>
                      )}
                    </p>
                  )
                ) : (
                  <p>
                    <strong className="text-slate-800 dark:text-slate-200">Razorpay Mode:</strong>{' '}
                    Add <code className="font-mono">RAZORPAY_KEY_ID</code>, <code className="font-mono">RAZORPAY_KEY_SECRET</code>, and optionally <code className="font-mono">RAZORPAY_WEBHOOK_SECRET</code> in <strong>Settings &gt; Secrets</strong> to accept ₹20 INR UPI/card payments. You can use 30-day Demo Mode immediately without keys.
                  </p>
                )}
              </div>
            </div>
          </div>

          {isAuthenticated && displayedHistory.length > 0 && (
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <button
                type="button"
                onClick={() => setShowHistory((v) => !v)}
                className="w-full flex items-center justify-between px-4 py-2.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer"
              >
                <span className="inline-flex items-center gap-2">
                  <History className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                  Subscription History ({displayedHistory.length})
                </span>
                <span className="text-slate-500 dark:text-slate-400">
                  {showHistory ? 'Hide' : 'Show'}
                </span>
              </button>
              {showHistory && (
                <div className="divide-y divide-slate-200 dark:divide-slate-800 border-t border-slate-200 dark:border-slate-800">
                  {displayedHistory.slice(0, 8).map((ev) => (
                    <div key={ev.eventId} className="px-4 py-2.5 flex items-center justify-between gap-3 text-[11px]">
                      <div className="min-w-0">
                        <div className="font-medium text-slate-800 dark:text-slate-200">
                          {ev.eventType.replace(/_/g, ' ')} · {ev.paymentMode}
                        </div>
                        <div className="text-slate-500 dark:text-slate-400 truncate">
                          {ev.note || `Activated ${formatDateLabel(ev.activatedAt)}`}
                          {ev.expiresAt ? ` · Expires ${formatDateLabel(ev.expiresAt)}` : ''}
                        </div>
                      </div>
                      <span className="font-mono shrink-0 text-slate-700 dark:text-slate-300">
                        ₹{ev.amountInr} · {ev.status}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-red-200 dark:border-red-900/70 bg-red-50 dark:bg-red-950/30 px-4 py-2.5 text-xs text-red-700 dark:text-red-300">
              {error}
            </div>
          )}
          {notice && (
            <div className="rounded-lg border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50 dark:bg-emerald-950/30 px-4 py-2.5 text-xs text-emerald-700 dark:text-emerald-300">
              {notice}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
