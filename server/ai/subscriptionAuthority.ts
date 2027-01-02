import crypto from 'node:crypto';
import {
  SERVER_PLANS,
  type MediaDailyUsage,
  type PlanTier,
  type ServerPlanDefinition,
} from './plans';
import { safeHexEquals } from './razorpayBilling';

export const DEMO_ACTIVATION_MESSAGE =
  'Success! Your Pro access is now active for 30 days. No money was charged.';
export const SUBSCRIPTION_DURATION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_HISTORY_PER_USER = 50;

export type BillingMode = 'free' | 'demo' | 'razorpay';
export type SubscriptionStatus = 'FREE' | 'ACTIVE' | 'CANCELLED' | 'EXPIRED';
export type SubscriptionEventType =
  | 'DEMO_ACTIVATED'
  | 'RAZORPAY_ACTIVATED'
  | 'RAZORPAY_RENEWED'
  | 'CANCELLED'
  | 'EXPIRED';

export interface ActiveSubscriptionInfo {
  mode: 'demo' | 'razorpay';
  status: 'ACTIVE' | 'CANCELLED' | 'EXPIRED';
  paymentId: string;
  orderId: string;
  activatedAt: string;
  expiresAt: string;
  cancelledAt?: string;
  amountInr: number;
  currency: 'INR';
  serverReceiptSig: string;
}

export interface SubscriptionHistoryEntry {
  eventId: string;
  ownerId: string;
  eventType: SubscriptionEventType;
  paymentMode: 'DEMO' | 'RAZORPAY' | 'SYSTEM';
  planTier: PlanTier;
  status: 'ACTIVE' | 'CANCELLED' | 'EXPIRED';
  amountInr: number;
  currency: 'INR';
  orderId?: string;
  paymentId?: string;
  activatedAt: string;
  expiresAt?: string;
  cancelledAt?: string;
  note?: string;
  serverReceiptSig: string;
}

export interface UserSubscriptionSnapshot {
  uid: string;
  currentTier: PlanTier;
  billingMode: BillingMode;
  subscriptionStatus: SubscriptionStatus;
  demoUsed: boolean;
  demoEligible: boolean;
  demoActivatedAt?: string;
  demoExpiresAt?: string;
  subscription: ActiveSubscriptionInfo | null;
  activePlan: ServerPlanDefinition;
  history: SubscriptionHistoryEntry[];
  mediaUsage: {
    ttsUsed: number;
    ttsLimit: number;
    transcribeUsed: number;
    transcribeLimit: number;
    visionUsed: number;
    visionLimit: number;
    visualUsed: number;
    visualLimit: number;
    imageGenUsed: number;
    imageGenLimit: number;
  };
}

export interface UserUsageLogEntry {
  id: number;
  timestamp: string;
  provider: string;
  modelId: string;
  requestType: string;
  outcome: string;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  errorCode?: string;
}

interface UserBillingRecord {
  uid: string;
  tier: PlanTier;
  billingMode: BillingMode;
  status: SubscriptionStatus;
  demoUsed: boolean;
  demoActivatedAt?: string;
  demoExpiresAt?: string;
  subscription: ActiveSubscriptionInfo | null;
  history: SubscriptionHistoryEntry[];
  mediaUsage: MediaDailyUsage;
  dailyDayKey: string;
  dailyRequestsUsed: number;
  usageLogs: UserUsageLogEntry[];
  nextUsageLogId: number;
}

export interface BillingSyncPayload {
  billingState: {
    ownerId: string;
    demoUsed: boolean;
    demoActivatedAt?: string;
    demoExpiresAt?: string;
    lastKnownTier: PlanTier;
    lastBillingMode: BillingMode;
    lastStatus: SubscriptionStatus;
    lastExpiresAt?: string;
    lastReceiptSig?: string;
  };
  historyEvent: SubscriptionHistoryEntry;
}

function defaultDayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function freshMediaUsage(nowMs: number): MediaDailyUsage {
  return {
    dayKey: defaultDayKey(nowMs),
    ttsUsed: 0,
    transcribeUsed: 0,
    visionUsed: 0,
    visualUsed: 0,
    imageGenUsed: 0,
  };
}

function randomEventId(prefix: string, nowMs: number): string {
  return `${prefix}_${nowMs}_${crypto.randomBytes(6).toString('hex')}`;
}

export interface SubscriptionAuthorityOptions {
  signingSecret?: string;
  nowMs?: () => number;
}

export class SubscriptionAuthority {
  private readonly users = new Map<string, UserBillingRecord>();
  private readonly signingSecret: string;
  private readonly nowMs: () => number;

  constructor(options: SubscriptionAuthorityOptions = {}) {
    const envSecret = (process.env.BILLING_STATE_SECRET ?? '').trim();
    this.signingSecret = options.signingSecret || envSecret || crypto.randomBytes(32).toString('hex');
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  private getOrCreate(uid: string): UserBillingRecord {
    const now = this.nowMs();
    const today = defaultDayKey(now);
    let rec = this.users.get(uid);
    if (!rec) {
      rec = {
        uid,
        tier: 'FREE',
        billingMode: 'free',
        status: 'FREE',
        demoUsed: false,
        subscription: null,
        history: [],
        mediaUsage: freshMediaUsage(now),
        dailyDayKey: today,
        dailyRequestsUsed: 0,
        usageLogs: [],
        nextUsageLogId: 1,
      };
      this.users.set(uid, rec);
    }
    if (rec.mediaUsage.dayKey !== today) {
      rec.mediaUsage = freshMediaUsage(now);
    }
    if (rec.dailyDayKey !== today) {
      rec.dailyDayKey = today;
      rec.dailyRequestsUsed = 0;
    }
    return rec;
  }

  private pushHistory(rec: UserBillingRecord, entry: SubscriptionHistoryEntry) {
    rec.history = [entry, ...rec.history.filter((h) => h.eventId !== entry.eventId)].slice(
      0,
      MAX_HISTORY_PER_USER
    );
  }

  signReceipt(payload: {
    ownerId: string;
    paymentMode: 'DEMO' | 'RAZORPAY' | 'SYSTEM';
    planTier: PlanTier;
    status: 'ACTIVE' | 'CANCELLED' | 'EXPIRED';
    orderId?: string;
    paymentId?: string;
    activatedAt: string;
    expiresAt?: string;
    cancelledAt?: string;
  }): string {
    const canonical = [
      payload.ownerId,
      payload.paymentMode,
      payload.planTier,
      payload.status,
      payload.orderId ?? '',
      payload.paymentId ?? '',
      payload.activatedAt,
      payload.expiresAt ?? '',
      payload.cancelledAt ?? '',
    ].join('|');
    return crypto.createHmac('sha256', this.signingSecret).update(canonical).digest('hex');
  }

  verifyReceipt(payload: {
    ownerId: string;
    paymentMode: 'DEMO' | 'RAZORPAY' | 'SYSTEM';
    planTier: PlanTier;
    status: 'ACTIVE' | 'CANCELLED' | 'EXPIRED';
    orderId?: string;
    paymentId?: string;
    activatedAt: string;
    expiresAt?: string;
    cancelledAt?: string;
    serverReceiptSig: string;
  }): boolean {
    if (!payload.serverReceiptSig) return false;
    const expected = this.signReceipt(payload);
    return safeHexEquals(expected, payload.serverReceiptSig.trim().toLowerCase());
  }

  private reconcileExpiration(rec: UserBillingRecord): SubscriptionHistoryEntry | null {
    if (rec.status !== 'ACTIVE' || !rec.subscription?.expiresAt) {
      return null;
    }
    const now = this.nowMs();
    const expiryMs = new Date(rec.subscription.expiresAt).getTime();
    if (!Number.isFinite(expiryMs) || expiryMs > now) {
      return null;
    }

    const expiredSub = rec.subscription;
    const expiredAtIso = new Date(now).toISOString();
    rec.tier = 'FREE';
    rec.billingMode = 'free';
    rec.status = 'EXPIRED';
    rec.subscription = {
      ...expiredSub,
      status: 'EXPIRED',
    };

    const sig = this.signReceipt({
      ownerId: rec.uid,
      paymentMode: 'SYSTEM',
      planTier: 'FREE',
      status: 'EXPIRED',
      orderId: expiredSub.orderId,
      paymentId: expiredSub.paymentId,
      activatedAt: expiredSub.activatedAt,
      expiresAt: expiredSub.expiresAt,
    });

    const entry: SubscriptionHistoryEntry = {
      eventId: randomEventId('evt_exp', now),
      ownerId: rec.uid,
      eventType: 'EXPIRED',
      paymentMode: 'SYSTEM',
      planTier: 'FREE',
      status: 'EXPIRED',
      amountInr: 0,
      currency: 'INR',
      orderId: expiredSub.orderId,
      paymentId: expiredSub.paymentId,
      activatedAt: expiredSub.activatedAt,
      expiresAt: expiredSub.expiresAt,
      note: `${expiredSub.mode === 'demo' ? '30-day Demo' : 'Pro'} subscription expired on ${expiredAtIso.slice(0, 10)}.`,
      serverReceiptSig: sig,
    };
    this.pushHistory(rec, entry);
    return entry;
  }

  private buildBillingState(rec: UserBillingRecord): BillingSyncPayload['billingState'] {
    return {
      ownerId: rec.uid,
      demoUsed: rec.demoUsed,
      ...(rec.demoActivatedAt ? { demoActivatedAt: rec.demoActivatedAt } : {}),
      ...(rec.demoExpiresAt ? { demoExpiresAt: rec.demoExpiresAt } : {}),
      lastKnownTier: rec.tier,
      lastBillingMode: rec.billingMode,
      lastStatus: rec.status,
      ...(rec.subscription?.expiresAt ? { lastExpiresAt: rec.subscription.expiresAt } : {}),
      ...(rec.subscription?.serverReceiptSig ? { lastReceiptSig: rec.subscription.serverReceiptSig } : {}),
    };
  }

  /**
   * Monotonically applies a persisted demoUsed flag (e.g. loaded from Firestore REST API)
   * so users cannot bypass the one-demo-per-account rule across server restarts.
   */
  markDemoUsed(uid: string, meta?: { activatedAt?: string; expiresAt?: string }) {
    const rec = this.getOrCreate(uid);
    rec.demoUsed = true;
    if (meta?.activatedAt && !rec.demoActivatedAt) rec.demoActivatedAt = meta.activatedAt;
    if (meta?.expiresAt && !rec.demoExpiresAt) rec.demoExpiresAt = meta.expiresAt;
  }

  hasUsedDemo(uid: string): boolean {
    return this.getOrCreate(uid).demoUsed;
  }

  getSnapshot(uid: string): UserSubscriptionSnapshot {
    const rec = this.getOrCreate(uid);
    this.reconcileExpiration(rec);
    const activePlan = SERVER_PLANS[rec.tier];
    return {
      uid: rec.uid,
      currentTier: rec.tier,
      billingMode: rec.billingMode,
      subscriptionStatus: rec.status,
      demoUsed: rec.demoUsed,
      demoEligible: !rec.demoUsed,
      ...(rec.demoActivatedAt ? { demoActivatedAt: rec.demoActivatedAt } : {}),
      ...(rec.demoExpiresAt ? { demoExpiresAt: rec.demoExpiresAt } : {}),
      subscription: rec.subscription ? { ...rec.subscription } : null,
      activePlan,
      history: rec.history.map((h) => ({ ...h })),
      mediaUsage: {
        ttsUsed: rec.mediaUsage.ttsUsed,
        ttsLimit: activePlan.audioTtsDailyLimit,
        transcribeUsed: rec.mediaUsage.transcribeUsed,
        transcribeLimit: activePlan.audioTranscribeDailyLimit,
        visionUsed: rec.mediaUsage.visionUsed,
        visionLimit: activePlan.visionDailyLimit,
        visualUsed: rec.mediaUsage.visualUsed,
        visualLimit: activePlan.visualDailyLimit,
        imageGenUsed: rec.mediaUsage.imageGenUsed,
        imageGenLimit: activePlan.imageGenDailyLimit,
      },
    };
  }

  getActivePlan(uid: string): ServerPlanDefinition {
    const rec = this.getOrCreate(uid);
    this.reconcileExpiration(rec);
    return SERVER_PLANS[rec.tier];
  }

  activateDemo(uid: string): {
    snapshot: UserSubscriptionSnapshot;
    syncPayload: BillingSyncPayload;
    message: string;
  } {
    const rec = this.getOrCreate(uid);
    this.reconcileExpiration(rec);

    if (rec.demoUsed) {
      throw new Error('DEMO_ALREADY_USED');
    }

    const now = this.nowMs();
    const activatedAt = new Date(now).toISOString();
    const expiresAt = new Date(now + SUBSCRIPTION_DURATION_MS).toISOString();
    const orderId = `demo_order_${now}_${crypto.randomBytes(4).toString('hex')}`;
    const paymentId = `demo_free_${now}_${crypto.randomBytes(4).toString('hex')}`;

    const receiptSig = this.signReceipt({
      ownerId: uid,
      paymentMode: 'DEMO',
      planTier: 'PRO',
      status: 'ACTIVE',
      orderId,
      paymentId,
      activatedAt,
      expiresAt,
    });

    rec.tier = 'PRO';
    rec.billingMode = 'demo';
    rec.status = 'ACTIVE';
    rec.demoUsed = true;
    rec.demoActivatedAt = activatedAt;
    rec.demoExpiresAt = expiresAt;
    rec.subscription = {
      mode: 'demo',
      status: 'ACTIVE',
      orderId,
      paymentId,
      activatedAt,
      expiresAt,
      amountInr: 0,
      currency: 'INR',
      serverReceiptSig: receiptSig,
    };

    const event: SubscriptionHistoryEntry = {
      eventId: randomEventId('evt_demo', now),
      ownerId: uid,
      eventType: 'DEMO_ACTIVATED',
      paymentMode: 'DEMO',
      planTier: 'PRO',
      status: 'ACTIVE',
      amountInr: 0,
      currency: 'INR',
      orderId,
      paymentId,
      activatedAt,
      expiresAt,
      note: '30-day free Pro demonstration activated. No money was charged.',
      serverReceiptSig: receiptSig,
    };
    this.pushHistory(rec, event);

    return {
      snapshot: this.getSnapshot(uid),
      syncPayload: {
        billingState: this.buildBillingState(rec),
        historyEvent: event,
      },
      message: DEMO_ACTIVATION_MESSAGE,
    };
  }

  activateRazorpay(params: {
    uid: string;
    orderId: string;
    paymentId: string;
    amountPaise: number;
    currency: string;
  }): {
    snapshot: UserSubscriptionSnapshot;
    syncPayload: BillingSyncPayload;
    eventType: 'RAZORPAY_ACTIVATED' | 'RAZORPAY_RENEWED';
  } {
    const { uid, orderId, paymentId, amountPaise, currency } = params;
    if (amountPaise !== SERVER_PLANS.PRO.amountPaise || currency !== 'INR') {
      throw new Error('INVALID_PAYMENT_AMOUNT');
    }
    const rec = this.getOrCreate(uid);
    this.reconcileExpiration(rec);

    const now = this.nowMs();
    const isRenewal = rec.status === 'ACTIVE' && rec.billingMode === 'razorpay' && rec.subscription?.expiresAt;
    const baseMs = isRenewal
      ? Math.max(now, new Date(rec.subscription!.expiresAt).getTime())
      : now;
    const activatedAt = new Date(now).toISOString();
    const expiresAt = new Date(baseMs + SUBSCRIPTION_DURATION_MS).toISOString();
    const eventType: 'RAZORPAY_ACTIVATED' | 'RAZORPAY_RENEWED' = isRenewal
      ? 'RAZORPAY_RENEWED'
      : 'RAZORPAY_ACTIVATED';

    const receiptSig = this.signReceipt({
      ownerId: uid,
      paymentMode: 'RAZORPAY',
      planTier: 'PRO',
      status: 'ACTIVE',
      orderId,
      paymentId,
      activatedAt,
      expiresAt,
    });

    rec.tier = 'PRO';
    rec.billingMode = 'razorpay';
    rec.status = 'ACTIVE';
    rec.subscription = {
      mode: 'razorpay',
      status: 'ACTIVE',
      orderId,
      paymentId,
      activatedAt,
      expiresAt,
      amountInr: SERVER_PLANS.PRO.priceInr,
      currency: 'INR',
      serverReceiptSig: receiptSig,
    };

    const event: SubscriptionHistoryEntry = {
      eventId: randomEventId(isRenewal ? 'evt_ren' : 'evt_rzp', now),
      ownerId: uid,
      eventType,
      paymentMode: 'RAZORPAY',
      planTier: 'PRO',
      status: 'ACTIVE',
      amountInr: SERVER_PLANS.PRO.priceInr,
      currency: 'INR',
      orderId,
      paymentId,
      activatedAt,
      expiresAt,
      note: isRenewal
        ? 'Razorpay ₹20 INR Pro subscription renewed for 30 days.'
        : 'Razorpay ₹20 INR payment verified server-side. Pro active for 30 days.',
      serverReceiptSig: receiptSig,
    };
    this.pushHistory(rec, event);

    return {
      snapshot: this.getSnapshot(uid),
      syncPayload: {
        billingState: this.buildBillingState(rec),
        historyEvent: event,
      },
      eventType,
    };
  }

  cancelSubscription(
    uid: string,
    reason = 'Cancelled by user.'
  ): {
    snapshot: UserSubscriptionSnapshot;
    syncPayload: BillingSyncPayload;
  } {
    const rec = this.getOrCreate(uid);
    this.reconcileExpiration(rec);

    const now = this.nowMs();
    const cancelledAt = new Date(now).toISOString();
    const prevSub = rec.subscription;
    const prevMode: 'DEMO' | 'RAZORPAY' | 'SYSTEM' =
      prevSub?.mode === 'razorpay' ? 'RAZORPAY' : prevSub?.mode === 'demo' ? 'DEMO' : 'SYSTEM';

    rec.tier = 'FREE';
    rec.billingMode = 'free';
    rec.status = 'CANCELLED';
    if (prevSub) {
      rec.subscription = {
        ...prevSub,
        status: 'CANCELLED',
        cancelledAt,
      };
    }

    const sig = this.signReceipt({
      ownerId: uid,
      paymentMode: prevMode,
      planTier: 'FREE',
      status: 'CANCELLED',
      orderId: prevSub?.orderId,
      paymentId: prevSub?.paymentId,
      activatedAt: prevSub?.activatedAt ?? cancelledAt,
      expiresAt: prevSub?.expiresAt,
      cancelledAt,
    });

    const event: SubscriptionHistoryEntry = {
      eventId: randomEventId('evt_cancel', now),
      ownerId: uid,
      eventType: 'CANCELLED',
      paymentMode: prevMode,
      planTier: 'FREE',
      status: 'CANCELLED',
      amountInr: 0,
      currency: 'INR',
      ...(prevSub?.orderId ? { orderId: prevSub.orderId } : {}),
      ...(prevSub?.paymentId ? { paymentId: prevSub.paymentId } : {}),
      activatedAt: prevSub?.activatedAt ?? cancelledAt,
      ...(prevSub?.expiresAt ? { expiresAt: prevSub.expiresAt } : {}),
      cancelledAt,
      note: reason.slice(0, 240),
      serverReceiptSig: sig,
    };
    this.pushHistory(rec, event);

    return {
      snapshot: this.getSnapshot(uid),
      syncPayload: {
        billingState: this.buildBillingState(rec),
        historyEvent: event,
      },
    };
  }

  expireSubscription(
    uid: string,
    reason = 'Subscription reached expiration date.'
  ): {
    snapshot: UserSubscriptionSnapshot;
    syncPayload: BillingSyncPayload;
  } {
    const rec = this.getOrCreate(uid);
    const now = this.nowMs();
    const expiredAt = new Date(now).toISOString();
    const prevSub = rec.subscription;

    rec.tier = 'FREE';
    rec.billingMode = 'free';
    rec.status = 'EXPIRED';
    if (prevSub) {
      rec.subscription = {
        ...prevSub,
        status: 'EXPIRED',
        expiresAt: expiredAt,
      };
    }

    const sig = this.signReceipt({
      ownerId: uid,
      paymentMode: 'SYSTEM',
      planTier: 'FREE',
      status: 'EXPIRED',
      orderId: prevSub?.orderId,
      paymentId: prevSub?.paymentId,
      activatedAt: prevSub?.activatedAt ?? expiredAt,
      expiresAt: expiredAt,
    });

    const event: SubscriptionHistoryEntry = {
      eventId: randomEventId('evt_exp', now),
      ownerId: uid,
      eventType: 'EXPIRED',
      paymentMode: 'SYSTEM',
      planTier: 'FREE',
      status: 'EXPIRED',
      amountInr: 0,
      currency: 'INR',
      ...(prevSub?.orderId ? { orderId: prevSub.orderId } : {}),
      ...(prevSub?.paymentId ? { paymentId: prevSub.paymentId } : {}),
      activatedAt: prevSub?.activatedAt ?? expiredAt,
      expiresAt: expiredAt,
      note: reason.slice(0, 240),
      serverReceiptSig: sig,
    };
    this.pushHistory(rec, event);

    return {
      snapshot: this.getSnapshot(uid),
      syncPayload: {
        billingState: this.buildBillingState(rec),
        historyEvent: event,
      },
    };
  }

  consumeMedia(
    uid: string,
    kind: 'tts' | 'transcribe' | 'vision' | 'visual' | 'imageGen'
  ) {
    const rec = this.getOrCreate(uid);
    this.reconcileExpiration(rec);
    const plan = SERVER_PLANS[rec.tier];
    if (kind === 'tts') {
      if (rec.mediaUsage.ttsUsed >= plan.audioTtsDailyLimit) throw new Error('TTS_QUOTA_EXCEEDED');
      rec.mediaUsage.ttsUsed += 1;
    } else if (kind === 'transcribe') {
      if (rec.mediaUsage.transcribeUsed >= plan.audioTranscribeDailyLimit) {
        throw new Error('TRANSCRIBE_QUOTA_EXCEEDED');
      }
      rec.mediaUsage.transcribeUsed += 1;
    } else if (kind === 'vision') {
      if (rec.mediaUsage.visionUsed >= plan.visionDailyLimit) throw new Error('VISION_QUOTA_EXCEEDED');
      rec.mediaUsage.visionUsed += 1;
    } else if (kind === 'visual') {
      if (rec.mediaUsage.visualUsed >= plan.visualDailyLimit) throw new Error('VISUAL_QUOTA_EXCEEDED');
      rec.mediaUsage.visualUsed += 1;
    } else if (kind === 'imageGen') {
      if (rec.mediaUsage.imageGenUsed >= plan.imageGenDailyLimit) throw new Error('IMAGE_GEN_QUOTA_EXCEEDED');
      rec.mediaUsage.imageGenUsed += 1;
    }
  }

  getDailyUsage(uid: string): { used: number; limit: number } {
    const rec = this.getOrCreate(uid);
    this.reconcileExpiration(rec);
    const plan = SERVER_PLANS[rec.tier];
    return { used: rec.dailyRequestsUsed, limit: plan.dailyRequestsLimit };
  }

  consumeDailyRequest(uid: string, count = 1): { used: number; limit: number } {
    const rec = this.getOrCreate(uid);
    this.reconcileExpiration(rec);
    const plan = SERVER_PLANS[rec.tier];
    const safeCount = Math.max(1, Math.min(20, Math.round(count)));
    if (rec.dailyRequestsUsed + safeCount > plan.dailyRequestsLimit) {
      throw new Error('DAILY_QUOTA_EXCEEDED');
    }
    rec.dailyRequestsUsed += safeCount;
    return { used: rec.dailyRequestsUsed, limit: plan.dailyRequestsLimit };
  }

  recordUserUsage(uid: string, entry: Omit<UserUsageLogEntry, 'id' | 'timestamp'>) {
    const rec = this.getOrCreate(uid);
    rec.usageLogs.unshift({
      ...entry,
      id: rec.nextUsageLogId++,
      timestamp: new Date(this.nowMs()).toISOString(),
    });
    if (rec.usageLogs.length > 200) {
      rec.usageLogs.length = 200;
    }
  }

  getUserUsageSummary(uid: string) {
    const rec = this.getOrCreate(uid);
    this.reconcileExpiration(rec);
    const plan = SERVER_PLANS[rec.tier];
    const byProviderMap = new Map<
      string,
      { provider: string; total: number; succeeded: number; failed: number; avgLatencyMs: number; _latSum: number }
    >();
    let totalSuccess = 0;
    let totalFailed = 0;
    let totalOutputTokens = 0;
    let totalInputTokens = 0;

    for (const log of rec.usageLogs) {
      const bucket = byProviderMap.get(log.provider) ?? {
        provider: log.provider,
        total: 0,
        succeeded: 0,
        failed: 0,
        avgLatencyMs: 0,
        _latSum: 0,
      };
      bucket.total += 1;
      bucket._latSum += log.latencyMs;
      totalInputTokens += log.inputTokens;
      totalOutputTokens += log.outputTokens;
      if (log.outcome === 'SUCCESS') {
        bucket.succeeded += 1;
        totalSuccess += 1;
      } else {
        bucket.failed += 1;
        totalFailed += 1;
      }
      byProviderMap.set(log.provider, bucket);
    }

    const byProvider = Array.from(byProviderMap.values()).map(({ _latSum, ...rest }) => ({
      ...rest,
      avgLatencyMs: rest.total > 0 ? Math.round(_latSum / rest.total) : 0,
    }));

    return {
      dailyUsed: rec.dailyRequestsUsed,
      dailyLimit: plan.dailyRequestsLimit,
      planTier: plan.tier,
      totalCalls: rec.usageLogs.length,
      totalSuccess,
      totalFailed,
      totalInputTokens,
      totalOutputTokens,
      byProvider,
      recentLogs: rec.usageLogs.slice(0, 30),
      mediaUsage: {
        ttsUsed: rec.mediaUsage.ttsUsed,
        ttsLimit: plan.audioTtsDailyLimit,
        transcribeUsed: rec.mediaUsage.transcribeUsed,
        transcribeLimit: plan.audioTranscribeDailyLimit,
        visionUsed: rec.mediaUsage.visionUsed,
        visionLimit: plan.visionDailyLimit,
        visualUsed: rec.mediaUsage.visualUsed,
        visualLimit: plan.visualDailyLimit,
        imageGenUsed: rec.mediaUsage.imageGenUsed,
        imageGenLimit: plan.imageGenDailyLimit,
      },
    };
  }
}

/**
 * Best-effort read of the caller's own Firestore billingState/current document via the
 * Firestore REST API using the caller's verified Firebase ID token (zero IAM required).
 * Only the monotonic demoUsed flag is trusted from Firestore — never tier/Pro claims.
 */
export async function fetchUserDemoUsedFromFirestore(params: {
  projectId: string;
  databaseId: string;
  uid: string;
  idToken: string;
}): Promise<{ demoUsed: boolean; demoActivatedAt?: string; demoExpiresAt?: string } | null> {
  const { projectId, databaseId, uid, idToken } = params;
  if (!projectId || !databaseId || !uid || !idToken) return null;
  try {
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      projectId
    )}/databases/${encodeURIComponent(databaseId)}/documents/users/${encodeURIComponent(
      uid
    )}/billingState/current`;
    const res = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${idToken}` },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const doc = (await res.json()) as {
      fields?: {
        demoUsed?: { booleanValue?: boolean };
        demoActivatedAt?: { stringValue?: string };
        demoExpiresAt?: { stringValue?: string };
      };
    };
    const demoUsed = doc.fields?.demoUsed?.booleanValue === true;
    return {
      demoUsed,
      demoActivatedAt: doc.fields?.demoActivatedAt?.stringValue,
      demoExpiresAt: doc.fields?.demoExpiresAt?.stringValue,
    };
  } catch {
    return null;
  }
}
