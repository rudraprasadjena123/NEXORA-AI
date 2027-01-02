import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cert, getApp, getApps, initializeApp, type ServiceAccount } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import {
  SERVER_PLANS,
  type MediaDailyUsage,
  type PlanTier,
  type ServerPlanDefinition,
} from './plans';
import {
  DEMO_ACTIVATION_MESSAGE,
  SUBSCRIPTION_DURATION_MS,
  type ActiveSubscriptionInfo,
  type BillingMode,
  type SubscriptionHistoryEntry,
  type SubscriptionStatus,
  type UserSubscriptionSnapshot,
  type UserUsageLogEntry,
} from './subscriptionAuthority';
import { safeHexEquals, type RazorpayOrderRecord } from './razorpayBilling';
import type { TaskCategory } from './types';

const ORDER_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_HISTORY_LIMIT = 50;
const MAX_USAGE_LOGS_QUERY = 200;

export interface PersistedProfileRecord {
  id: string;
  fullName: string;
  email: string;
  defaultTaskCategory: TaskCategory;
  theme: 'light' | 'dark' | 'system';
  plan: PlanTier;
  updatedAt: string;
}

interface PersistedBillingDoc {
  ownerId: string;
  tier: PlanTier;
  billingMode: BillingMode;
  status: SubscriptionStatus;
  demoUsed: boolean;
  demoActivatedAt?: string;
  demoExpiresAt?: string;
  subscription: ActiveSubscriptionInfo | null;
  createdAt: string;
  updatedAt: string;
}

interface PersistedUsageDoc {
  ownerId: string;
  dailyDayKey: string;
  dailyRequestsUsed: number;
  mediaUsage: MediaDailyUsage;
  nextUsageLogId: number;
  updatedAt: string;
}

interface PersistedPaymentDoc {
  paymentId: string;
  orderId: string;
  ownerUid: string;
  amountPaise: number;
  currency: 'INR';
  status: 'paid' | 'refunded' | 'cancelled';
  processedAt: number;
}

interface PersistedWebhookEventDoc {
  eventKey: string;
  eventName: string;
  processedAt: number;
}

export interface ServerDocSnapshot {
  id: string;
  exists: boolean;
  data(): Record<string, unknown> | undefined;
}

export interface ServerTransaction {
  get(docPath: string): Promise<ServerDocSnapshot>;
  set(docPath: string, data: Record<string, unknown>): void;
  update(docPath: string, data: Record<string, unknown>): void;
  delete(docPath: string): void;
}

export interface ServerFirestoreAdapter {
  readonly mode: 'firestore-admin' | 'memory-fallback';
  getDoc(docPath: string): Promise<ServerDocSnapshot>;
  setDoc(docPath: string, data: Record<string, unknown>): Promise<void>;
  deleteDoc(docPath: string): Promise<void>;
  listDocs(
    collectionPath: string,
    options?: { orderByField?: string; direction?: 'asc' | 'desc'; limit?: number }
  ): Promise<ServerDocSnapshot[]>;
  runTransaction<T>(fn: (tx: ServerTransaction) => Promise<T>): Promise<T>;
}

/**
 * Wraps a real firebase-admin Firestore instance into the minimal transactional adapter.
 * Enforces document path validity and delegates concurrency control to Firestore transactions.
 */
export function createAdminFirestoreAdapter(db: Firestore): ServerFirestoreAdapter {
  return {
    mode: 'firestore-admin',
    async getDoc(docPath: string): Promise<ServerDocSnapshot> {
      const snap = await db.doc(docPath).get();
      return {
        id: snap.id,
        exists: snap.exists,
        data: () => snap.data() as Record<string, unknown> | undefined,
      };
    },
    async setDoc(docPath: string, data: Record<string, unknown>): Promise<void> {
      await db.doc(docPath).set(stripUndefined(data));
    },
    async deleteDoc(docPath: string): Promise<void> {
      await db.doc(docPath).delete();
    },
    async listDocs(collectionPath, options): Promise<ServerDocSnapshot[]> {
      let query: FirebaseFirestore.Query = db.collection(collectionPath);
      if (options?.orderByField) {
        query = query.orderBy(options.orderByField, options.direction ?? 'desc');
      }
      if (options?.limit) {
        query = query.limit(options.limit);
      }
      const snap = await query.get();
      return snap.docs.map((d) => ({
        id: d.id,
        exists: d.exists,
        data: () => d.data() as Record<string, unknown> | undefined,
      }));
    },
    async runTransaction<T>(fn: (tx: ServerTransaction) => Promise<T>): Promise<T> {
      return db.runTransaction(async (adminTx) => {
        const wrapper: ServerTransaction = {
          async get(docPath: string): Promise<ServerDocSnapshot> {
            const snap = await adminTx.get(db.doc(docPath));
            return {
              id: snap.id,
              exists: snap.exists,
              data: () => snap.data() as Record<string, unknown> | undefined,
            };
          },
          set(docPath: string, data: Record<string, unknown>) {
            adminTx.set(db.doc(docPath), stripUndefined(data));
          },
          update(docPath: string, data: Record<string, unknown>) {
            adminTx.update(db.doc(docPath), stripUndefined(data));
          },
          delete(docPath: string) {
            adminTx.delete(db.doc(docPath));
          },
        };
        return fn(wrapper);
      });
    },
  };
}

function deepClone<T>(val: T): T {
  if (val === undefined || val === null) return val;
  return JSON.parse(JSON.stringify(val)) as T;
}

function stripUndefined<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = stripUndefined(v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out as T;
}

/**
 * Shared transactional backing store used only when FIREBASE_SERVICE_ACCOUNT_JSON is unset
 * in local preview or inside automated restart tests. Enforces Firestore's read-before-write
 * transaction rule and serializes concurrent transactions atomically.
 */
export class InMemoryFirestoreDatabase {
  private readonly docs = new Map<string, Record<string, unknown>>();
  private txTail: Promise<void> = Promise.resolve();

  createAdapter(): ServerFirestoreAdapter {
    const db = this;
    return {
      mode: 'memory-fallback',
      async getDoc(docPath: string): Promise<ServerDocSnapshot> {
        const parts = docPath.split('/');
        const id = parts[parts.length - 1] ?? docPath;
        const found = db.docs.get(docPath);
        return {
          id,
          exists: found !== undefined,
          data: () => (found ? deepClone(found) : undefined),
        };
      },
      async setDoc(docPath: string, data: Record<string, unknown>): Promise<void> {
        db.docs.set(docPath, deepClone(stripUndefined(data)));
      },
      async deleteDoc(docPath: string): Promise<void> {
        db.docs.delete(docPath);
      },
      async listDocs(collectionPath, options): Promise<ServerDocSnapshot[]> {
        const prefix = collectionPath.endsWith('/') ? collectionPath : `${collectionPath}/`;
        const matches: ServerDocSnapshot[] = [];
        for (const [fullPath, raw] of db.docs.entries()) {
          if (!fullPath.startsWith(prefix)) continue;
          const rest = fullPath.slice(prefix.length);
          if (rest.includes('/')) continue; // direct children only
          matches.push({
            id: rest,
            exists: true,
            data: () => deepClone(raw),
          });
        }
        if (options?.orderByField) {
          const field = options.orderByField;
          const dir = options.direction === 'asc' ? 1 : -1;
          matches.sort((a, b) => {
            const av = a.data()?.[field];
            const bv = b.data()?.[field];
            if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
            return String(av ?? '').localeCompare(String(bv ?? '')) * dir;
          });
        }
        return options?.limit ? matches.slice(0, options.limit) : matches;
      },
      async runTransaction<T>(fn: (tx: ServerTransaction) => Promise<T>): Promise<T> {
        let release!: () => void;
        const prev = db.txTail;
        db.txTail = new Promise<void>((resolve) => {
          release = resolve;
        });
        await prev;
        try {
          let wrote = false;
          const stagedSets = new Map<string, Record<string, unknown>>();
          const stagedDeletes = new Set<string>();
          const tx: ServerTransaction = {
            async get(docPath: string): Promise<ServerDocSnapshot> {
              if (wrote) {
                throw new Error('FIRESTORE_TX_READ_AFTER_WRITE');
              }
              const parts = docPath.split('/');
              const id = parts[parts.length - 1] ?? docPath;
              const found = db.docs.get(docPath);
              return {
                id,
                exists: found !== undefined,
                data: () => (found ? deepClone(found) : undefined),
              };
            },
            set(docPath: string, data: Record<string, unknown>) {
              wrote = true;
              stagedDeletes.delete(docPath);
              stagedSets.set(docPath, deepClone(stripUndefined(data)));
            },
            update(docPath: string, data: Record<string, unknown>) {
              wrote = true;
              const current = stagedSets.get(docPath) ?? db.docs.get(docPath);
              if (!current) {
                throw new Error(`FIRESTORE_DOC_NOT_FOUND:${docPath}`);
              }
              stagedSets.set(docPath, deepClone(stripUndefined({ ...current, ...data })));
            },
            delete(docPath: string) {
              wrote = true;
              stagedSets.delete(docPath);
              stagedDeletes.add(docPath);
            },
          };
          const result = await fn(tx);
          for (const [k, v] of stagedSets.entries()) {
            db.docs.set(k, v);
          }
          for (const k of stagedDeletes) {
            db.docs.delete(k);
          }
          return result;
        } finally {
          release();
        }
      },
    };
  }
}

export interface FirebaseAppletConfig {
  projectId: string;
  firestoreDatabaseId: string;
}

export function readFirebaseAppletConfig(): FirebaseAppletConfig {
  let projectId = (process.env.FIREBASE_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT || '').trim();
  let firestoreDatabaseId = (process.env.FIREBASE_DATABASE_ID || '').trim();
  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
      projectId?: unknown;
      firestoreDatabaseId?: unknown;
    };
    if (!projectId && typeof raw.projectId === 'string') {
      projectId = raw.projectId.trim();
    }
    if (!firestoreDatabaseId && typeof raw.firestoreDatabaseId === 'string') {
      firestoreDatabaseId = raw.firestoreDatabaseId.trim();
    }
  } catch {
    // Optional in isolated test environments
  }
  return { projectId, firestoreDatabaseId };
}

export function parseServiceAccountJson(raw: string): ServiceAccount & { project_id: string } {
  let trimmed = raw.trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.startsWith('"{'))
  ) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  const parsed = JSON.parse(trimmed) as Record<string, unknown>;
  const projectId = typeof parsed.project_id === 'string' ? parsed.project_id.trim() : '';
  const clientEmail = typeof parsed.client_email === 'string' ? parsed.client_email.trim() : '';
  const rawPrivateKey = typeof parsed.private_key === 'string' ? parsed.private_key : '';
  const privateKey = rawPrivateKey.replace(/\\n/g, '\n');

  if (!projectId || !clientEmail || !privateKey.includes('BEGIN')) {
    throw new Error('INVALID_FIREBASE_SERVICE_ACCOUNT_JSON');
  }
  return {
    projectId,
    project_id: projectId,
    clientEmail,
    privateKey,
  };
}

export function initServerFirestoreAdapter(): ServerFirestoreAdapter {
  const rawCreds = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON ?? '').trim();
  const appletConfig = readFirebaseAppletConfig();

  if (!rawCreds) {
    if (process.env.NODE_ENV !== 'test') {
      console.warn(
        '[Persistence] FIREBASE_SERVICE_ACCOUNT_JSON is not set; using volatile in-memory fallback. Configure FIREBASE_SERVICE_ACCOUNT_JSON in server secrets to persist subscriptions, usage, profiles, orders, and webhooks in Firestore.'
      );
    }
    return new InMemoryFirestoreDatabase().createAdapter();
  }

  const serviceAccount = parseServiceAccountJson(rawCreds);
  const targetProjectId = appletConfig.projectId || serviceAccount.project_id;
  const app = getApps().length
    ? getApp()
    : initializeApp({
        credential: cert(serviceAccount),
        projectId: targetProjectId,
      });

  const dbId = appletConfig.firestoreDatabaseId;
  const db = dbId && dbId !== '(default)' ? getFirestore(app, dbId) : getFirestore(app);
  return createAdminFirestoreAdapter(db);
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

function hashDocKey(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

function randomEventId(prefix: string, nowMs: number): string {
  return `${prefix}_${nowMs}_${crypto.randomBytes(6).toString('hex')}`;
}

function sanitizeDocId(raw: string, fallbackPrefix = 'id'): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  return cleaned || `${fallbackPrefix}_${Date.now()}`;
}

export interface ServerPersistenceOptions {
  adapter?: ServerFirestoreAdapter;
  signingSecret?: string;
  nowMs?: () => number;
}

/**
 * Authoritative Firestore-backed server store for subscriptions, demoUsed,
 * profiles, daily/media usage quotas, usage logs, Razorpay orders, and
 * processed webhook events. All critical mutations run in Firestore transactions.
 */
export class ServerPersistenceStore {
  readonly adapter: ServerFirestoreAdapter;
  private readonly signingSecret: string;
  private readonly nowMs: () => number;

  constructor(options: ServerPersistenceOptions = {}) {
    this.adapter = options.adapter ?? initServerFirestoreAdapter();
    const envSecret = (process.env.BILLING_STATE_SECRET ?? '').trim();
    this.signingSecret =
      options.signingSecret || envSecret || crypto.randomBytes(32).toString('hex');
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  private billingPath(uid: string) {
    return `users/${sanitizeDocId(uid, 'u')}/billingState/current`;
  }

  private historyCollection(uid: string) {
    return `users/${sanitizeDocId(uid, 'u')}/subscriptionHistory`;
  }

  private usageStatePath(uid: string) {
    return `users/${sanitizeDocId(uid, 'u')}/usageState/current`;
  }

  private usageLogsCollection(uid: string) {
    return `users/${sanitizeDocId(uid, 'u')}/serverUsageLogs`;
  }

  private profilePath(uid: string) {
    return `users/${sanitizeDocId(uid, 'u')}/serverProfile/current`;
  }

  private orderPath(orderId: string) {
    return `razorpayOrders/${sanitizeDocId(orderId, 'ord')}`;
  }

  private paymentPath(paymentId: string) {
    return `razorpayPayments/${sanitizeDocId(paymentId, 'pay')}`;
  }

  private webhookEventPath(eventKey: string) {
    return `razorpayWebhookEvents/${hashDocKey(eventKey)}`;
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

  private parseBillingDoc(uid: string, snap: ServerDocSnapshot, now: number): PersistedBillingDoc {
    const nowIso = new Date(now).toISOString();
    if (!snap.exists) {
      return {
        ownerId: uid,
        tier: 'FREE',
        billingMode: 'free',
        status: 'FREE',
        demoUsed: false,
        subscription: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
    }
    const raw = snap.data() ?? {};
    const tier: PlanTier = raw.tier === 'PRO' ? 'PRO' : 'FREE';
    const billingMode: BillingMode =
      raw.billingMode === 'demo' || raw.billingMode === 'razorpay' ? raw.billingMode : 'free';
    const status: SubscriptionStatus =
      raw.status === 'ACTIVE' || raw.status === 'CANCELLED' || raw.status === 'EXPIRED'
        ? raw.status
        : 'FREE';
    return {
      ownerId: uid,
      tier,
      billingMode,
      status,
      demoUsed: raw.demoUsed === true,
      ...(typeof raw.demoActivatedAt === 'string' ? { demoActivatedAt: raw.demoActivatedAt } : {}),
      ...(typeof raw.demoExpiresAt === 'string' ? { demoExpiresAt: raw.demoExpiresAt } : {}),
      subscription: (raw.subscription as ActiveSubscriptionInfo | null) ?? null,
      createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : nowIso,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : nowIso,
    };
  }

  private parseUsageDoc(uid: string, snap: ServerDocSnapshot, now: number): PersistedUsageDoc {
    const today = defaultDayKey(now);
    const nowIso = new Date(now).toISOString();
    if (!snap.exists) {
      return {
        ownerId: uid,
        dailyDayKey: today,
        dailyRequestsUsed: 0,
        mediaUsage: freshMediaUsage(now),
        nextUsageLogId: 1,
        updatedAt: nowIso,
      };
    }
    const raw = snap.data() ?? {};
    const rawMedia = (raw.mediaUsage ?? {}) as Partial<MediaDailyUsage>;
    const dailyDayKey = typeof raw.dailyDayKey === 'string' ? raw.dailyDayKey : today;
    const dailyRequestsUsed =
      dailyDayKey === today && typeof raw.dailyRequestsUsed === 'number' && Number.isFinite(raw.dailyRequestsUsed)
        ? Math.max(0, Math.round(raw.dailyRequestsUsed))
        : 0;
    const mediaUsage: MediaDailyUsage =
      rawMedia.dayKey === today
        ? {
            dayKey: today,
            ttsUsed: Math.max(0, Math.round(Number(rawMedia.ttsUsed ?? 0))),
            transcribeUsed: Math.max(0, Math.round(Number(rawMedia.transcribeUsed ?? 0))),
            visionUsed: Math.max(0, Math.round(Number(rawMedia.visionUsed ?? 0))),
            visualUsed: Math.max(0, Math.round(Number(rawMedia.visualUsed ?? 0))),
            imageGenUsed: Math.max(0, Math.round(Number(rawMedia.imageGenUsed ?? 0))),
          }
        : freshMediaUsage(now);

    return {
      ownerId: uid,
      dailyDayKey: today,
      dailyRequestsUsed,
      mediaUsage,
      nextUsageLogId:
        typeof raw.nextUsageLogId === 'number' && Number.isFinite(raw.nextUsageLogId)
          ? Math.max(1, Math.round(raw.nextUsageLogId))
          : 1,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : nowIso,
    };
  }

  private reconcileExpiration(
    billing: PersistedBillingDoc,
    now: number
  ): { expired: boolean; billing: PersistedBillingDoc; historyEvent?: SubscriptionHistoryEntry } {
    if (billing.status !== 'ACTIVE' || !billing.subscription?.expiresAt) {
      return { expired: false, billing };
    }
    const expiryMs = new Date(billing.subscription.expiresAt).getTime();
    if (!Number.isFinite(expiryMs) || expiryMs > now) {
      return { expired: false, billing };
    }

    const nowIso = new Date(now).toISOString();
    const expiredSub: ActiveSubscriptionInfo = { ...billing.subscription, status: 'EXPIRED' };
    const updated: PersistedBillingDoc = {
      ...billing,
      tier: 'FREE',
      billingMode: 'free',
      status: 'EXPIRED',
      subscription: expiredSub,
      updatedAt: nowIso,
    };
    const sig = this.signReceipt({
      ownerId: billing.ownerId,
      paymentMode: 'SYSTEM',
      planTier: 'FREE',
      status: 'EXPIRED',
      orderId: expiredSub.orderId,
      paymentId: expiredSub.paymentId,
      activatedAt: expiredSub.activatedAt,
      expiresAt: expiredSub.expiresAt,
    });
    const historyEvent: SubscriptionHistoryEntry = {
      eventId: randomEventId('evt_exp', now),
      ownerId: billing.ownerId,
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
      note: `${expiredSub.mode === 'demo' ? '30-day Demo' : 'Pro'} subscription expired on ${nowIso.slice(0, 10)}.`,
      serverReceiptSig: sig,
    };
    return { expired: true, billing: updated, historyEvent };
  }

  private formatSnapshot(
    uid: string,
    billing: PersistedBillingDoc,
    usage: PersistedUsageDoc,
    history: SubscriptionHistoryEntry[]
  ): UserSubscriptionSnapshot {
    const activePlan = SERVER_PLANS[billing.tier];
    return {
      uid,
      currentTier: billing.tier,
      billingMode: billing.billingMode,
      subscriptionStatus: billing.status,
      demoUsed: billing.demoUsed,
      demoEligible: !billing.demoUsed,
      ...(billing.demoActivatedAt ? { demoActivatedAt: billing.demoActivatedAt } : {}),
      ...(billing.demoExpiresAt ? { demoExpiresAt: billing.demoExpiresAt } : {}),
      subscription: billing.subscription ? { ...billing.subscription } : null,
      activePlan,
      history,
      mediaUsage: {
        ttsUsed: usage.mediaUsage.ttsUsed,
        ttsLimit: activePlan.audioTtsDailyLimit,
        transcribeUsed: usage.mediaUsage.transcribeUsed,
        transcribeLimit: activePlan.audioTranscribeDailyLimit,
        visionUsed: usage.mediaUsage.visionUsed,
        visionLimit: activePlan.visionDailyLimit,
        visualUsed: usage.mediaUsage.visualUsed,
        visualLimit: activePlan.visualDailyLimit,
        imageGenUsed: usage.mediaUsage.imageGenUsed,
        imageGenLimit: activePlan.imageGenDailyLimit,
      },
    };
  }

  private async listHistory(uid: string): Promise<SubscriptionHistoryEntry[]> {
    const docs = await this.adapter.listDocs(this.historyCollection(uid), {
      orderByField: 'createdAtMs',
      direction: 'desc',
      limit: MAX_HISTORY_LIMIT,
    });
    return docs.map((d) => {
      const { createdAtMs: _ignore, ...rest } = (d.data() ?? {}) as Record<string, unknown>;
      return rest as unknown as SubscriptionHistoryEntry;
    });
  }

  private buildHistoryDoc(entry: SubscriptionHistoryEntry, nowMs: number): Record<string, unknown> {
    return {
      ...entry,
      createdAtMs: nowMs,
      createdAt: new Date(nowMs).toISOString(),
    };
  }

  async getSnapshot(uid: string): Promise<UserSubscriptionSnapshot> {
    const now = this.nowMs();
    const { billing, usage } = await this.adapter.runTransaction(async (tx) => {
      const [bSnap, uSnap] = await Promise.all([
        tx.get(this.billingPath(uid)),
        tx.get(this.usageStatePath(uid)),
      ]);
      const parsedBilling = this.parseBillingDoc(uid, bSnap, now);
      const parsedUsage = this.parseUsageDoc(uid, uSnap, now);
      const reconciled = this.reconcileExpiration(parsedBilling, now);
      if (reconciled.expired && reconciled.historyEvent) {
        tx.set(this.billingPath(uid), reconciled.billing as unknown as Record<string, unknown>);
        tx.set(
          `${this.historyCollection(uid)}/${reconciled.historyEvent.eventId}`,
          this.buildHistoryDoc(reconciled.historyEvent, now)
        );
      }
      return { billing: reconciled.billing, usage: parsedUsage };
    });

    const history = await this.listHistory(uid);
    return this.formatSnapshot(uid, billing, usage, history);
  }

  async getActivePlan(uid: string): Promise<ServerPlanDefinition> {
    const snapshot = await this.getSnapshot(uid);
    return snapshot.activePlan;
  }

  async activateDemo(uid: string): Promise<{
    snapshot: UserSubscriptionSnapshot;
    usage: { used: number; limit: number };
    message: string;
  }> {
    const now = this.nowMs();
    const { billing, usage } = await this.adapter.runTransaction(async (tx) => {
      const [bSnap, uSnap] = await Promise.all([
        tx.get(this.billingPath(uid)),
        tx.get(this.usageStatePath(uid)),
      ]);
      const current = this.reconcileExpiration(this.parseBillingDoc(uid, bSnap, now), now);
      if (current.billing.demoUsed) {
        throw new Error('DEMO_ALREADY_USED');
      }

      const parsedUsage = this.parseUsageDoc(uid, uSnap, now);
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

      const nextBilling: PersistedBillingDoc = {
        ownerId: uid,
        tier: 'PRO',
        billingMode: 'demo',
        status: 'ACTIVE',
        demoUsed: true,
        demoActivatedAt: activatedAt,
        demoExpiresAt: expiresAt,
        subscription: {
          mode: 'demo',
          status: 'ACTIVE',
          orderId,
          paymentId,
          activatedAt,
          expiresAt,
          amountInr: 0,
          currency: 'INR',
          serverReceiptSig: receiptSig,
        },
        createdAt: current.billing.createdAt,
        updatedAt: activatedAt,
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

      tx.set(this.billingPath(uid), nextBilling as unknown as Record<string, unknown>);
      tx.set(`${this.historyCollection(uid)}/${event.eventId}`, this.buildHistoryDoc(event, now));
      return { billing: nextBilling, usage: parsedUsage };
    });

    const history = await this.listHistory(uid);
    const snapshot = this.formatSnapshot(uid, billing, usage, history);
    return {
      snapshot,
      usage: { used: usage.dailyRequestsUsed, limit: snapshot.activePlan.dailyRequestsLimit },
      message: DEMO_ACTIVATION_MESSAGE,
    };
  }

  async registerRazorpayOrder(order: {
    orderId: string;
    ownerUid: string;
    amountPaise: number;
    currency: string;
    receipt: string;
    ttlMs?: number;
  }): Promise<RazorpayOrderRecord> {
    if (order.amountPaise !== SERVER_PLANS.PRO.amountPaise || order.currency !== 'INR') {
      throw new Error('INVALID_ORDER_AMOUNT');
    }
    const now = this.nowMs();
    const record: RazorpayOrderRecord = {
      orderId: order.orderId,
      ownerUid: order.ownerUid,
      amountPaise: SERVER_PLANS.PRO.amountPaise,
      currency: 'INR',
      receipt: order.receipt,
      status: 'created',
      createdAt: now,
      expiresAt: now + (order.ttlMs ?? ORDER_TTL_MS),
    };
    await this.adapter.setDoc(
      this.orderPath(order.orderId),
      record as unknown as Record<string, unknown>
    );
    return record;
  }

  async getRazorpayOrder(orderId: string): Promise<RazorpayOrderRecord | undefined> {
    const snap = await this.adapter.getDoc(this.orderPath(orderId));
    if (!snap.exists) return undefined;
    const record = snap.data() as unknown as RazorpayOrderRecord;
    if (record.status === 'created' && this.nowMs() > record.expiresAt) {
      return undefined;
    }
    return record;
  }

  /**
   * Atomically settles a verified Razorpay payment inside a single Firestore transaction:
   * checks order existence, ownership, payment ID conflict, idempotency, activates/renews Pro,
   * writes the payment ledger doc, and appends immutable subscription history.
   */
  async settleRazorpayPayment(params: {
    uid: string;
    orderId: string;
    paymentId: string;
    amountPaise: number;
    currency: string;
    allowCreateMissingOrder?: boolean;
    webhookEvent?: { eventKey: string; eventName: string };
  }): Promise<{
    alreadyProcessed: boolean;
    duplicateWebhook: boolean;
    snapshot: UserSubscriptionSnapshot;
    usage: { used: number; limit: number };
    order: RazorpayOrderRecord;
  }> {
    if (params.amountPaise !== SERVER_PLANS.PRO.amountPaise || params.currency !== 'INR') {
      throw new Error('INVALID_ORDER_AMOUNT');
    }

    const now = this.nowMs();
    const txResult = await this.adapter.runTransaction(async (tx) => {
      const reads: Promise<ServerDocSnapshot>[] = [
        tx.get(this.orderPath(params.orderId)),
        tx.get(this.paymentPath(params.paymentId)),
        tx.get(this.billingPath(params.uid)),
        tx.get(this.usageStatePath(params.uid)),
      ];
      if (params.webhookEvent) {
        reads.push(tx.get(this.webhookEventPath(params.webhookEvent.eventKey)));
      }
      const [orderSnap, paySnap, billingSnap, usageSnap, webhookSnap] = await Promise.all(reads);
      const parsedUsage = this.parseUsageDoc(params.uid, usageSnap, now);

      if (webhookSnap?.exists) {
        const existingBilling = this.reconcileExpiration(
          this.parseBillingDoc(params.uid, billingSnap, now),
          now
        ).billing;
        const existingOrder = orderSnap.exists
          ? (orderSnap.data() as unknown as RazorpayOrderRecord)
          : {
              orderId: params.orderId,
              ownerUid: params.uid,
              amountPaise: params.amountPaise,
              currency: 'INR' as const,
              receipt: '',
              status: 'paid' as const,
              paymentId: params.paymentId,
              createdAt: now,
              expiresAt: now + ORDER_TTL_MS,
            };
        return {
          alreadyProcessed: true,
          duplicateWebhook: true,
          billing: existingBilling,
          usage: parsedUsage,
          order: existingOrder,
        };
      }

      let order: RazorpayOrderRecord;
      if (!orderSnap.exists) {
        if (!params.allowCreateMissingOrder) {
          throw new Error('ORDER_NOT_FOUND');
        }
        order = {
          orderId: params.orderId,
          ownerUid: params.uid,
          amountPaise: SERVER_PLANS.PRO.amountPaise,
          currency: 'INR',
          receipt: `wh_${params.orderId.slice(0, 24)}`,
          status: 'created',
          createdAt: now,
          expiresAt: now + ORDER_TTL_MS,
        };
      } else {
        order = orderSnap.data() as unknown as RazorpayOrderRecord;
        if (order.status === 'created' && now > order.expiresAt && !params.allowCreateMissingOrder) {
          throw new Error('ORDER_NOT_FOUND');
        }
      }

      if (order.ownerUid && order.ownerUid !== params.uid) {
        throw new Error('ORDER_OWNER_MISMATCH');
      }
      if (order.amountPaise !== SERVER_PLANS.PRO.amountPaise || order.currency !== 'INR') {
        throw new Error('INVALID_ORDER_AMOUNT');
      }

      if (paySnap.exists) {
        const payDoc = paySnap.data() as unknown as PersistedPaymentDoc;
        if (payDoc.orderId !== params.orderId) {
          throw new Error('PAYMENT_ID_CONFLICT');
        }
        if (params.webhookEvent) {
          const whDoc: PersistedWebhookEventDoc = {
            eventKey: params.webhookEvent.eventKey,
            eventName: params.webhookEvent.eventName,
            processedAt: now,
          };
          tx.set(
            this.webhookEventPath(params.webhookEvent.eventKey),
            whDoc as unknown as Record<string, unknown>
          );
        }
        const existingBilling = this.reconcileExpiration(
          this.parseBillingDoc(params.uid, billingSnap, now),
          now
        ).billing;
        return {
          alreadyProcessed: true,
          duplicateWebhook: false,
          billing: existingBilling,
          usage: parsedUsage,
          order,
        };
      }

      if (order.status === 'paid') {
        if (params.webhookEvent) {
          tx.set(this.webhookEventPath(params.webhookEvent.eventKey), {
            eventKey: params.webhookEvent.eventKey,
            eventName: params.webhookEvent.eventName,
            processedAt: now,
          });
        }
        const existingBilling = this.reconcileExpiration(
          this.parseBillingDoc(params.uid, billingSnap, now),
          now
        ).billing;
        return {
          alreadyProcessed: true,
          duplicateWebhook: false,
          billing: existingBilling,
          usage: parsedUsage,
          order,
        };
      }

      const reconciled = this.reconcileExpiration(
        this.parseBillingDoc(params.uid, billingSnap, now),
        now
      ).billing;
      const isRenewal =
        reconciled.status === 'ACTIVE' &&
        reconciled.billingMode === 'razorpay' &&
        Boolean(reconciled.subscription?.expiresAt);
      const baseMs = isRenewal
        ? Math.max(now, new Date(reconciled.subscription!.expiresAt).getTime())
        : now;
      const activatedAt = new Date(now).toISOString();
      const expiresAt = new Date(baseMs + SUBSCRIPTION_DURATION_MS).toISOString();
      const eventType = isRenewal ? 'RAZORPAY_RENEWED' : 'RAZORPAY_ACTIVATED';

      const receiptSig = this.signReceipt({
        ownerId: params.uid,
        paymentMode: 'RAZORPAY',
        planTier: 'PRO',
        status: 'ACTIVE',
        orderId: params.orderId,
        paymentId: params.paymentId,
        activatedAt,
        expiresAt,
      });

      const updatedOrder: RazorpayOrderRecord = {
        ...order,
        ownerUid: params.uid,
        status: 'paid',
        paymentId: params.paymentId,
      };
      const paymentDoc: PersistedPaymentDoc = {
        paymentId: params.paymentId,
        orderId: params.orderId,
        ownerUid: params.uid,
        amountPaise: SERVER_PLANS.PRO.amountPaise,
        currency: 'INR',
        status: 'paid',
        processedAt: now,
      };
      const nextBilling: PersistedBillingDoc = {
        ...reconciled,
        tier: 'PRO',
        billingMode: 'razorpay',
        status: 'ACTIVE',
        subscription: {
          mode: 'razorpay',
          status: 'ACTIVE',
          orderId: params.orderId,
          paymentId: params.paymentId,
          activatedAt,
          expiresAt,
          amountInr: SERVER_PLANS.PRO.priceInr,
          currency: 'INR',
          serverReceiptSig: receiptSig,
        },
        updatedAt: activatedAt,
      };
      const event: SubscriptionHistoryEntry = {
        eventId: randomEventId(isRenewal ? 'evt_ren' : 'evt_rzp', now),
        ownerId: params.uid,
        eventType,
        paymentMode: 'RAZORPAY',
        planTier: 'PRO',
        status: 'ACTIVE',
        amountInr: SERVER_PLANS.PRO.priceInr,
        currency: 'INR',
        orderId: params.orderId,
        paymentId: params.paymentId,
        activatedAt,
        expiresAt,
        note: isRenewal
          ? 'Razorpay ₹20 INR Pro subscription renewed for 30 days.'
          : 'Razorpay ₹20 INR payment verified server-side. Pro active for 30 days.',
        serverReceiptSig: receiptSig,
      };

      tx.set(this.orderPath(params.orderId), updatedOrder as unknown as Record<string, unknown>);
      tx.set(this.paymentPath(params.paymentId), paymentDoc as unknown as Record<string, unknown>);
      tx.set(this.billingPath(params.uid), nextBilling as unknown as Record<string, unknown>);
      tx.set(`${this.historyCollection(params.uid)}/${event.eventId}`, this.buildHistoryDoc(event, now));
      if (params.webhookEvent) {
        tx.set(this.webhookEventPath(params.webhookEvent.eventKey), {
          eventKey: params.webhookEvent.eventKey,
          eventName: params.webhookEvent.eventName,
          processedAt: now,
        });
      }

      return {
        alreadyProcessed: false,
        duplicateWebhook: false,
        billing: nextBilling,
        usage: parsedUsage,
        order: updatedOrder,
      };
    });

    const history = await this.listHistory(params.uid);
    const snapshot = this.formatSnapshot(params.uid, txResult.billing, txResult.usage, history);
    return {
      alreadyProcessed: txResult.alreadyProcessed,
      duplicateWebhook: txResult.duplicateWebhook,
      snapshot,
      usage: {
        used: txResult.usage.dailyRequestsUsed,
        limit: snapshot.activePlan.dailyRequestsLimit,
      },
      order: txResult.order,
    };
  }

  async resolveOrderOwnerFromWebhook(params: {
    paymentId?: string;
    orderId?: string;
  }): Promise<{ ownerUid?: string; orderId?: string }> {
    if (params.paymentId) {
      const pSnap = await this.adapter.getDoc(this.paymentPath(params.paymentId));
      if (pSnap.exists) {
        const pay = pSnap.data() as unknown as PersistedPaymentDoc;
        return { ownerUid: pay.ownerUid, orderId: pay.orderId };
      }
    }
    if (params.orderId) {
      const oSnap = await this.adapter.getDoc(this.orderPath(params.orderId));
      if (oSnap.exists) {
        const ord = oSnap.data() as unknown as RazorpayOrderRecord;
        return { ownerUid: ord.ownerUid, orderId: ord.orderId };
      }
    }
    return {};
  }

  async claimWebhookEventIfNew(eventKey: string, eventName: string): Promise<boolean> {
    if (!eventKey) return false;
    const now = this.nowMs();
    return this.adapter.runTransaction(async (tx) => {
      const snap = await tx.get(this.webhookEventPath(eventKey));
      if (snap.exists) return true;
      tx.set(this.webhookEventPath(eventKey), {
        eventKey,
        eventName,
        processedAt: now,
      });
      return false;
    });
  }

  async cancelSubscription(
    uid: string,
    reason = 'Cancelled by user.',
    options?: {
      orderId?: string;
      paymentId?: string;
      orderStatus?: 'refunded' | 'cancelled';
      webhookEvent?: { eventKey: string; eventName: string };
    }
  ): Promise<{
    duplicateWebhook: boolean;
    snapshot: UserSubscriptionSnapshot;
    usage: { used: number; limit: number };
  }> {
    const now = this.nowMs();
    const res = await this.adapter.runTransaction(async (tx) => {
      const reads: Promise<ServerDocSnapshot>[] = [
        tx.get(this.billingPath(uid)),
        tx.get(this.usageStatePath(uid)),
      ];
      if (options?.orderId) reads.push(tx.get(this.orderPath(options.orderId)));
      else reads.push(Promise.resolve({ id: '', exists: false, data: () => undefined }));
      if (options?.webhookEvent) reads.push(tx.get(this.webhookEventPath(options.webhookEvent.eventKey)));
      else reads.push(Promise.resolve({ id: '', exists: false, data: () => undefined }));

      const [bSnap, uSnap, orderSnap, whSnap] = await Promise.all(reads);
      const parsedUsage = this.parseUsageDoc(uid, uSnap, now);
      const current = this.reconcileExpiration(this.parseBillingDoc(uid, bSnap, now), now).billing;

      if (whSnap.exists) {
        return { duplicateWebhook: true, billing: current, usage: parsedUsage };
      }

      const cancelledAt = new Date(now).toISOString();
      const prevSub = current.subscription;
      const prevMode: 'DEMO' | 'RAZORPAY' | 'SYSTEM' =
        prevSub?.mode === 'razorpay' ? 'RAZORPAY' : prevSub?.mode === 'demo' ? 'DEMO' : 'SYSTEM';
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

      const nextBilling: PersistedBillingDoc = {
        ...current,
        tier: 'FREE',
        billingMode: 'free',
        status: 'CANCELLED',
        subscription: prevSub ? { ...prevSub, status: 'CANCELLED', cancelledAt } : null,
        updatedAt: cancelledAt,
      };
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

      tx.set(this.billingPath(uid), nextBilling as unknown as Record<string, unknown>);
      tx.set(`${this.historyCollection(uid)}/${event.eventId}`, this.buildHistoryDoc(event, now));
      if (options?.orderId && orderSnap.exists) {
        tx.update(this.orderPath(options.orderId), {
          status: options.orderStatus ?? 'cancelled',
        });
      }
      if (options?.webhookEvent) {
        tx.set(this.webhookEventPath(options.webhookEvent.eventKey), {
          eventKey: options.webhookEvent.eventKey,
          eventName: options.webhookEvent.eventName,
          processedAt: now,
        });
      }
      return { duplicateWebhook: false, billing: nextBilling, usage: parsedUsage };
    });

    const history = await this.listHistory(uid);
    const snapshot = this.formatSnapshot(uid, res.billing, res.usage, history);
    return {
      duplicateWebhook: res.duplicateWebhook,
      snapshot,
      usage: { used: res.usage.dailyRequestsUsed, limit: snapshot.activePlan.dailyRequestsLimit },
    };
  }

  async expireSubscription(
    uid: string,
    reason = 'Subscription reached expiration date.',
    webhookEvent?: { eventKey: string; eventName: string }
  ): Promise<{
    duplicateWebhook: boolean;
    snapshot: UserSubscriptionSnapshot;
    usage: { used: number; limit: number };
  }> {
    const now = this.nowMs();
    const res = await this.adapter.runTransaction(async (tx) => {
      const reads: Promise<ServerDocSnapshot>[] = [
        tx.get(this.billingPath(uid)),
        tx.get(this.usageStatePath(uid)),
      ];
      if (webhookEvent) reads.push(tx.get(this.webhookEventPath(webhookEvent.eventKey)));
      else reads.push(Promise.resolve({ id: '', exists: false, data: () => undefined }));

      const [bSnap, uSnap, whSnap] = await Promise.all(reads);
      const parsedUsage = this.parseUsageDoc(uid, uSnap, now);
      const current = this.parseBillingDoc(uid, bSnap, now);
      if (whSnap.exists) {
        return { duplicateWebhook: true, billing: current, usage: parsedUsage };
      }

      const expiredAt = new Date(now).toISOString();
      const prevSub = current.subscription;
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
      const nextBilling: PersistedBillingDoc = {
        ...current,
        tier: 'FREE',
        billingMode: 'free',
        status: 'EXPIRED',
        subscription: prevSub ? { ...prevSub, status: 'EXPIRED', expiresAt: expiredAt } : null,
        updatedAt: expiredAt,
      };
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
      tx.set(this.billingPath(uid), nextBilling as unknown as Record<string, unknown>);
      tx.set(`${this.historyCollection(uid)}/${event.eventId}`, this.buildHistoryDoc(event, now));
      if (webhookEvent) {
        tx.set(this.webhookEventPath(webhookEvent.eventKey), {
          eventKey: webhookEvent.eventKey,
          eventName: webhookEvent.eventName,
          processedAt: now,
        });
      }
      return { duplicateWebhook: false, billing: nextBilling, usage: parsedUsage };
    });

    const history = await this.listHistory(uid);
    const snapshot = this.formatSnapshot(uid, res.billing, res.usage, history);
    return {
      duplicateWebhook: res.duplicateWebhook,
      snapshot,
      usage: { used: res.usage.dailyRequestsUsed, limit: snapshot.activePlan.dailyRequestsLimit },
    };
  }

  async getDailyUsage(uid: string): Promise<{ used: number; limit: number }> {
    const now = this.nowMs();
    const [bSnap, uSnap] = await Promise.all([
      this.adapter.getDoc(this.billingPath(uid)),
      this.adapter.getDoc(this.usageStatePath(uid)),
    ]);
    const billing = this.reconcileExpiration(this.parseBillingDoc(uid, bSnap, now), now).billing;
    const usage = this.parseUsageDoc(uid, uSnap, now);
    const plan = SERVER_PLANS[billing.tier];
    return { used: usage.dailyRequestsUsed, limit: plan.dailyRequestsLimit };
  }

  async consumeDailyRequest(uid: string, count = 1): Promise<{ used: number; limit: number }> {
    const now = this.nowMs();
    const safeCount = Math.max(1, Math.min(20, Math.round(count)));
    return this.adapter.runTransaction(async (tx) => {
      const [bSnap, uSnap] = await Promise.all([
        tx.get(this.billingPath(uid)),
        tx.get(this.usageStatePath(uid)),
      ]);
      const reconciled = this.reconcileExpiration(this.parseBillingDoc(uid, bSnap, now), now);
      const usage = this.parseUsageDoc(uid, uSnap, now);
      const plan = SERVER_PLANS[reconciled.billing.tier];
      if (usage.dailyRequestsUsed + safeCount > plan.dailyRequestsLimit) {
        throw new Error('DAILY_QUOTA_EXCEEDED');
      }
      const nextUsage: PersistedUsageDoc = {
        ...usage,
        dailyRequestsUsed: usage.dailyRequestsUsed + safeCount,
        updatedAt: new Date(now).toISOString(),
      };
      if (reconciled.expired && reconciled.historyEvent) {
        tx.set(this.billingPath(uid), reconciled.billing as unknown as Record<string, unknown>);
        tx.set(
          `${this.historyCollection(uid)}/${reconciled.historyEvent.eventId}`,
          this.buildHistoryDoc(reconciled.historyEvent, now)
        );
      }
      tx.set(this.usageStatePath(uid), nextUsage as unknown as Record<string, unknown>);
      return { used: nextUsage.dailyRequestsUsed, limit: plan.dailyRequestsLimit };
    });
  }

  async consumeMedia(
    uid: string,
    kind: 'tts' | 'transcribe' | 'vision' | 'visual' | 'imageGen'
  ): Promise<UserSubscriptionSnapshot['mediaUsage']> {
    const now = this.nowMs();
    return this.adapter.runTransaction(async (tx) => {
      const [bSnap, uSnap] = await Promise.all([
        tx.get(this.billingPath(uid)),
        tx.get(this.usageStatePath(uid)),
      ]);
      const reconciled = this.reconcileExpiration(this.parseBillingDoc(uid, bSnap, now), now);
      const usage = this.parseUsageDoc(uid, uSnap, now);
      const plan = SERVER_PLANS[reconciled.billing.tier];
      const nextMedia: MediaDailyUsage = { ...usage.mediaUsage };

      if (kind === 'tts') {
        if (nextMedia.ttsUsed >= plan.audioTtsDailyLimit) throw new Error('TTS_QUOTA_EXCEEDED');
        nextMedia.ttsUsed += 1;
      } else if (kind === 'transcribe') {
        if (nextMedia.transcribeUsed >= plan.audioTranscribeDailyLimit) {
          throw new Error('TRANSCRIBE_QUOTA_EXCEEDED');
        }
        nextMedia.transcribeUsed += 1;
      } else if (kind === 'vision') {
        if (nextMedia.visionUsed >= plan.visionDailyLimit) throw new Error('VISION_QUOTA_EXCEEDED');
        nextMedia.visionUsed += 1;
      } else if (kind === 'visual') {
        if (nextMedia.visualUsed >= plan.visualDailyLimit) throw new Error('VISUAL_QUOTA_EXCEEDED');
        nextMedia.visualUsed += 1;
      } else if (kind === 'imageGen') {
        if (nextMedia.imageGenUsed >= plan.imageGenDailyLimit) {
          throw new Error('IMAGE_GEN_QUOTA_EXCEEDED');
        }
        nextMedia.imageGenUsed += 1;
      }

      const nextUsage: PersistedUsageDoc = {
        ...usage,
        mediaUsage: nextMedia,
        updatedAt: new Date(now).toISOString(),
      };
      if (reconciled.expired && reconciled.historyEvent) {
        tx.set(this.billingPath(uid), reconciled.billing as unknown as Record<string, unknown>);
        tx.set(
          `${this.historyCollection(uid)}/${reconciled.historyEvent.eventId}`,
          this.buildHistoryDoc(reconciled.historyEvent, now)
        );
      }
      tx.set(this.usageStatePath(uid), nextUsage as unknown as Record<string, unknown>);
      return {
        ttsUsed: nextMedia.ttsUsed,
        ttsLimit: plan.audioTtsDailyLimit,
        transcribeUsed: nextMedia.transcribeUsed,
        transcribeLimit: plan.audioTranscribeDailyLimit,
        visionUsed: nextMedia.visionUsed,
        visionLimit: plan.visionDailyLimit,
        visualUsed: nextMedia.visualUsed,
        visualLimit: plan.visualDailyLimit,
        imageGenUsed: nextMedia.imageGenUsed,
        imageGenLimit: plan.imageGenDailyLimit,
      };
    });
  }

  async recordUserUsage(uid: string, entry: Omit<UserUsageLogEntry, 'id' | 'timestamp'>): Promise<void> {
    const now = this.nowMs();
    await this.adapter.runTransaction(async (tx) => {
      const uSnap = await tx.get(this.usageStatePath(uid));
      const usage = this.parseUsageDoc(uid, uSnap, now);
      const id = usage.nextUsageLogId;
      const logEntry: UserUsageLogEntry & { createdAtMs: number } = {
        ...entry,
        id,
        timestamp: new Date(now).toISOString(),
        createdAtMs: now,
      };
      tx.set(this.usageStatePath(uid), {
        ...usage,
        nextUsageLogId: id + 1,
        updatedAt: new Date(now).toISOString(),
      });
      tx.set(
        `${this.usageLogsCollection(uid)}/log_${now}_${String(id).padStart(6, '0')}`,
        logEntry as unknown as Record<string, unknown>
      );
    });
  }

  async getUserUsageSummary(uid: string) {
    const now = this.nowMs();
    const [bSnap, uSnap, logDocs] = await Promise.all([
      this.adapter.getDoc(this.billingPath(uid)),
      this.adapter.getDoc(this.usageStatePath(uid)),
      this.adapter.listDocs(this.usageLogsCollection(uid), {
        orderByField: 'createdAtMs',
        direction: 'desc',
        limit: MAX_USAGE_LOGS_QUERY,
      }),
    ]);
    const billing = this.reconcileExpiration(this.parseBillingDoc(uid, bSnap, now), now).billing;
    const usage = this.parseUsageDoc(uid, uSnap, now);
    const plan = SERVER_PLANS[billing.tier];
    const logs = logDocs.map((d) => {
      const { createdAtMs: _ignore, ...rest } = (d.data() ?? {}) as Record<string, unknown>;
      return rest as unknown as UserUsageLogEntry;
    });

    const byProviderMap = new Map<
      string,
      { provider: string; total: number; succeeded: number; failed: number; avgLatencyMs: number; _latSum: number }
    >();
    let totalSuccess = 0;
    let totalFailed = 0;
    let totalOutputTokens = 0;
    let totalInputTokens = 0;

    for (const log of logs) {
      const bucket = byProviderMap.get(log.provider) ?? {
        provider: log.provider,
        total: 0,
        succeeded: 0,
        failed: 0,
        avgLatencyMs: 0,
        _latSum: 0,
      };
      bucket.total += 1;
      bucket._latSum += Number(log.latencyMs) || 0;
      totalInputTokens += Number(log.inputTokens) || 0;
      totalOutputTokens += Number(log.outputTokens) || 0;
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
      dailyUsed: usage.dailyRequestsUsed,
      dailyLimit: plan.dailyRequestsLimit,
      planTier: plan.tier,
      totalCalls: logs.length,
      totalSuccess,
      totalFailed,
      totalInputTokens,
      totalOutputTokens,
      byProvider,
      recentLogs: logs.slice(0, 30),
      mediaUsage: {
        ttsUsed: usage.mediaUsage.ttsUsed,
        ttsLimit: plan.audioTtsDailyLimit,
        transcribeUsed: usage.mediaUsage.transcribeUsed,
        transcribeLimit: plan.audioTranscribeDailyLimit,
        visionUsed: usage.mediaUsage.visionUsed,
        visionLimit: plan.visionDailyLimit,
        visualUsed: usage.mediaUsage.visualUsed,
        visualLimit: plan.visualDailyLimit,
        imageGenUsed: usage.mediaUsage.imageGenUsed,
        imageGenLimit: plan.imageGenDailyLimit,
      },
    };
  }

  async getOrCreateProfile(user: {
    uid: string;
    name?: string;
    email?: string;
  }): Promise<PersistedProfileRecord> {
    const now = this.nowMs();
    return this.adapter.runTransaction(async (tx) => {
      const [pSnap, bSnap] = await Promise.all([
        tx.get(this.profilePath(user.uid)),
        tx.get(this.billingPath(user.uid)),
      ]);
      const billing = this.reconcileExpiration(this.parseBillingDoc(user.uid, bSnap, now), now).billing;
      if (pSnap.exists) {
        const existing = pSnap.data() as unknown as PersistedProfileRecord;
        return { ...existing, plan: billing.tier };
      }
      const created: PersistedProfileRecord = {
        id: user.uid,
        fullName: (user.name || user.email?.split('@')[0] || 'Workspace User').slice(0, 120),
        email: user.email || '',
        defaultTaskCategory: 'general',
        theme: 'light',
        plan: billing.tier,
        updatedAt: new Date(now).toISOString(),
      };
      tx.set(this.profilePath(user.uid), created as unknown as Record<string, unknown>);
      return created;
    });
  }

  async updateProfile(
    user: { uid: string; name?: string; email?: string },
    patch: { fullName?: string; defaultTaskCategory?: TaskCategory; theme?: 'light' | 'dark' | 'system' }
  ): Promise<PersistedProfileRecord> {
    const now = this.nowMs();
    return this.adapter.runTransaction(async (tx) => {
      const [pSnap, bSnap] = await Promise.all([
        tx.get(this.profilePath(user.uid)),
        tx.get(this.billingPath(user.uid)),
      ]);
      const billing = this.reconcileExpiration(this.parseBillingDoc(user.uid, bSnap, now), now).billing;
      const base: PersistedProfileRecord = pSnap.exists
        ? (pSnap.data() as unknown as PersistedProfileRecord)
        : {
            id: user.uid,
            fullName: (user.name || user.email?.split('@')[0] || 'Workspace User').slice(0, 120),
            email: user.email || '',
            defaultTaskCategory: 'general',
            theme: 'light',
            plan: billing.tier,
            updatedAt: new Date(now).toISOString(),
          };
      const updated: PersistedProfileRecord = {
        ...base,
        fullName: patch.fullName ?? base.fullName,
        defaultTaskCategory: patch.defaultTaskCategory ?? base.defaultTaskCategory,
        theme: patch.theme ?? base.theme,
        plan: billing.tier,
        updatedAt: new Date(now).toISOString(),
      };
      tx.set(this.profilePath(user.uid), updated as unknown as Record<string, unknown>);
      return updated;
    });
  }

  async deleteProfile(uid: string): Promise<void> {
    await this.adapter.deleteDoc(this.profilePath(uid));
  }
}
