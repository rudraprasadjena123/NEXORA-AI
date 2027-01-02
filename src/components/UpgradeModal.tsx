import { useState } from 'react';
import { Check, Crown, Loader2, ShieldCheck, X } from 'lucide-react';
import { ORDERED_PLANS, type PlanTier } from '../lib/plans';
import { nexoraApi } from '../lib/nexoraApi';
import { ApiError } from '../lib/apiClient';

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
  paymentId: string;
  orderId: string;
  activatedAt: string;
  expiresAt: string;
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

interface UpgradeModalProps {
  open: boolean;
  currentTier: PlanTier;
  billingMode?: string;
  razorpayConfigured?: boolean;
  razorpayMode?: 'unconfigured' | 'test' | 'live' | 'invalid-prefix';
  webhookConfigured?: boolean;
  subscription?: SubscriptionInfo | null;
  userName?: string;
  userEmail?: string;
  onClose: () => void;
  onPlanChanged: (next: {
    tier: PlanTier;
    billingMode: string;
    subscription?: SubscriptionInfo | null;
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
  razorpayConfigured = false,
  razorpayMode = 'unconfigured',
  webhookConfigured = false,
  subscription = null,
  userName,
  userEmail,
  onClose,
  onPlanChanged,
}: UpgradeModalProps) {
  const [loading, setLoading] = useState<'upgrade' | 'downgrade' | 'verify' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  if (!open) return null;

  const handleUpgrade = async () => {
    setLoading('upgrade');
    setError(null);
    setNotice(null);
    try {
      const res = await nexoraApi.upgradeToPro();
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
              .then((verified) => {
                onPlanChanged({
                  tier: 'PRO',
                  billingMode: verified.billingMode ?? 'razorpay-active',
                  subscription: verified.subscription ?? null,
                  dailyUsed: verified.usage?.used,
                  dailyLimit: verified.usage?.limit,
                  mediaUsage: verified.mediaUsage,
                  message: verified.message,
                });
                setNotice(verified.message || 'Payment verified! Pro subscription is now active.');
              })
              .catch((verifyErr) => {
                setError(
                  verifyErr instanceof ApiError
                    ? verifyErr.message
                    : 'Payment received, but server verification failed. Contact support with your payment ID.'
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

      onPlanChanged({
        tier: 'PRO',
        billingMode: res.billingMode ?? 'preview-pro',
        dailyUsed: res.usage?.used,
        dailyLimit: res.usage?.limit,
        mediaUsage: res.mediaUsage,
        message: res.message,
      });
      setNotice(res.message || 'Pro preview mode activated.');
      setLoading(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to start Pro checkout right now.');
      setLoading(null);
    }
  };

  const handleDowngrade = async () => {
    setLoading('downgrade');
    setError(null);
    setNotice(null);
    try {
      const res = await nexoraApi.downgradeToFree();
      onPlanChanged({
        tier: 'FREE',
        billingMode: res.billingMode ?? 'free',
        subscription: null,
        dailyUsed: res.usage?.used,
        dailyLimit: res.usage?.limit,
        mediaUsage: res.mediaUsage,
        message: res.message,
      });
      setNotice(res.message || 'Switched to Free plan.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to switch to Free plan right now.');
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
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Simple two-tier pricing in Indian Rupees — Free forever or Pro for ₹20/month via UPI, Cards, or Netbanking.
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
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {ORDERED_PLANS.map((plan) => {
              const isPro = plan.tier === 'PRO';
              const isCurrent = currentTier === plan.tier;
              return (
                <div
                  key={plan.tier}
                  className={`rounded-xl border p-5 flex flex-col justify-between gap-5 ${
                    isPro
                      ? 'border-indigo-500 bg-indigo-50/40 dark:bg-indigo-950/25'
                      : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40'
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
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          {plan.tagline}
                        </p>
                      </div>
                      {isCurrent && (
                        <span className="px-2 py-0.5 text-[11px] font-medium rounded border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 shrink-0">
                          {isPro && billingMode === 'preview-pro' ? 'Preview Active' : 'Active'}
                        </span>
                      )}
                    </div>

                    <div className="flex items-baseline gap-1.5">
                      <span className="text-3xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">
                        {plan.priceLabel}
                      </span>
                      <span className="text-xs text-slate-500 dark:text-slate-400">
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
                    isCurrent ? (
                      <div className="space-y-2">
                        <button
                          type="button"
                          disabled
                          className="w-full py-2.5 px-4 text-xs font-medium rounded-lg border border-indigo-300 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 opacity-80"
                        >
                          {billingMode === 'razorpay-active'
                            ? 'Pro Subscription Active (₹20/mo Paid)'
                            : 'Pro Preview Active (No Charge)'}
                        </button>
                        {subscription && billingMode === 'razorpay-active' && (
                          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 text-center">
                            Receipt: {subscription.paymentId} · Valid until{' '}
                            {new Date(subscription.expiresAt).toLocaleDateString()}
                          </div>
                        )}
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleUpgrade()}
                        disabled={loading !== null}
                        className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white transition-colors cursor-pointer"
                      >
                        {(loading === 'upgrade' || loading === 'verify') && (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        )}
                        {loading === 'verify'
                          ? 'Verifying ₹20 Payment...'
                          : razorpayConfigured
                          ? 'Pay ₹20 / month (UPI / Card)'
                          : 'Test Pro Features (Preview Mode)'}
                      </button>
                    )
                  ) : isCurrent ? (
                    <button
                      type="button"
                      disabled
                      className="w-full py-2.5 px-4 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400 opacity-80"
                    >
                      Current Free Plan (₹0)
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleDowngrade()}
                      disabled={loading !== null}
                      className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-60 transition-colors cursor-pointer"
                    >
                      {loading === 'downgrade' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      Switch to Free (₹0)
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
                {razorpayConfigured ? (
                  razorpayMode === 'invalid-prefix' ? (
                    <p className="text-amber-800 dark:text-amber-300">
                      <strong>RAZORPAY_KEY_ID format looks invalid.</strong> Make sure it starts with <code className="font-mono">rzp_test_</code> (test mode) or <code className="font-mono">rzp_live_</code> (live mode) and matches your <code className="font-mono">RAZORPAY_KEY_SECRET</code> from Razorpay Dashboard &gt; Account &amp; Settings &gt; API Keys.
                    </p>
                  ) : (
                    <p>
                      <strong>
                        {razorpayMode === 'live'
                          ? 'Live ₹20 INR Razorpay Checkout is enabled.'
                          : 'Test-mode ₹20 INR Razorpay Checkout is enabled.'}
                      </strong>{' '}
                      Payments support UPI (GPay, PhonePe, Paytm), cards, and netbanking, and every payment is verified server-side with HMAC-SHA256 before unlocking Pro for 30 days.
                      {!webhookConfigured && (
                        <span className="block text-amber-700 dark:text-amber-300 mt-1">
                          Optional: add <code className="font-mono">RAZORPAY_WEBHOOK_SECRET</code> in Settings &gt; Secrets to enable webhook backup verification (<code className="font-mono">/api/v1/plans/webhook</code>).
                        </span>
                      )}
                    </p>
                  )
                ) : (
                  <>
                    <p className="font-medium text-slate-800 dark:text-slate-200">
                      Real-money ₹20 INR checkout is built &amp; ready — connect your Razorpay keys to go live:
                    </p>
                    <ol className="list-decimal list-inside space-y-1 text-[11px]">
                      <li>
                        Add <code className="font-mono">RAZORPAY_KEY_ID</code> and <code className="font-mono">RAZORPAY_KEY_SECRET</code> in <strong>Settings &gt; Secrets</strong> (use <code className="font-mono">rzp_test_...</code> first to test safely, then <code className="font-mono">rzp_live_...</code> for real money).
                      </li>
                      <li>
                        Optionally add <code className="font-mono">RAZORPAY_WEBHOOK_SECRET</code> and point your Razorpay webhook to <code className="font-mono">/api/v1/plans/webhook</code>.
                      </li>
                      <li>
                        Restart the app — the upgrade button switches automatically to real ₹20 INR UPI/card Razorpay Checkout with server-side signature verification.
                      </li>
                    </ol>
                  </>
                )}
              </div>
            </div>
          </div>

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
