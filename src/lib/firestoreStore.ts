import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Timestamp,
} from 'firebase/firestore';
import { deleteUser, type User } from 'firebase/auth';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import type { ProviderResponse } from '../components/ArenaView';
import type { DebateRunResult, JudgeEvaluationResult } from '../components/ComparisonView';
import type { SavedConversation } from '../components/HistoryView';
import type { ProfileTaskCategory, ProfileThemePreference } from '../components/ProfileView';

// Blueprint-synchronized volumetric limits (matching firebase-blueprint.json & firestore.rules)
const MAX_DISPLAY_NAME = 120;
const MAX_TITLE = 180;
const MAX_QUESTION = 8000;
const MAX_DOC_ANSWER = 40000;
const MAX_RESPONSES = 4;
const MAX_MODEL_TEXT = 18000;
const DAILY_LIMIT = 100;

export interface CloudUserProfile {
  uid: string;
  email: string;
  displayName: string;
  photoUrl?: string;
  defaultTaskCategory: ProfileTaskCategory;
  themePreference: ProfileThemePreference;
  plan: 'Free Tier (Multi-Model)';
  dailyLimit: number;
  dailyUsed: number;
  dailyDayKey: string;
}

export interface UsageLogInput {
  provider: string;
  modelId: string;
  requestType: 'ARENA' | 'JUDGE' | 'DEBATE' | 'DOC_QA' | 'AUDIO_TTS' | 'AUDIO_TRANSCRIBE' | 'IMAGE_ANALYZE';
  outcome: ProviderResponse['status'];
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  errorCode?: string;
}

export interface CloudUsageSummary {
  dailyUsed: number;
  dailyLimit: number;
  totalCalls: number;
  totalSuccess: number;
  totalFailed: number;
  totalOutputTokens: number;
  byProvider: {
    provider: string;
    total: number;
    succeeded: number;
    failed: number;
    avgLatencyMs: number;
  }[];
  recentLogs: {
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
  }[];
}

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function clampStr(raw: string | undefined | null, max: number, fallback = ''): string {
  const s = (raw ?? fallback).trim();
  return s.length > max ? s.slice(0, max) : s;
}

function sanitizeConvId(rawId: string): string {
  const cleaned = rawId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  return cleaned || `conv-${Date.now()}`;
}

function sanitizeResponses(responses: ProviderResponse[]): Record<string, unknown>[] {
  return responses.slice(0, MAX_RESPONSES).map((r) => {
    const out: Record<string, unknown> = {
      modelId: clampStr(r.modelId, 120, 'unknown'),
      provider: clampStr(r.provider, 40, 'unknown'),
      modelDisplayName: clampStr(r.modelDisplayName, 120, r.modelId),
      status: r.status,
      latencyMs: Math.max(0, Math.round(Number(r.latencyMs) || 0)),
    };
    if (typeof r.text === 'string' && r.text.length > 0) {
      out.text = r.text.slice(0, MAX_MODEL_TEXT);
    }
    if (typeof r.errorCode === 'string' && r.errorCode.length > 0) {
      out.errorCode = r.errorCode.slice(0, 80);
    }
    if (typeof r.errorMessage === 'string' && r.errorMessage.length > 0) {
      out.errorMessage = r.errorMessage.slice(0, 400);
    }
    if (typeof r.inputTokens === 'number' && Number.isFinite(r.inputTokens)) {
      out.inputTokens = Math.max(0, Math.round(r.inputTokens));
    }
    if (typeof r.outputTokens === 'number' && Number.isFinite(r.outputTokens)) {
      out.outputTokens = Math.max(0, Math.round(r.outputTokens));
    }
    return out;
  });
}

function sanitizeEvaluation(ev: JudgeEvaluationResult): Record<string, unknown> {
  return {
    judgeModelId: clampStr(ev.judgeModelId, 120, 'unknown'),
    judgeModelName: clampStr(ev.judgeModelName, 120, 'Judge'),
    evaluationType: ev.evaluationType,
    similarities: (ev.similarities ?? []).slice(0, 20).map((s) => String(s).slice(0, 500)),
    disagreements: (ev.disagreements ?? []).slice(0, 20).map((d) => ({
      topic: clampStr(d.topic, 200, 'Disagreement'),
      severity: d.severity,
      type: d.type,
      modelsInvolved: (d.modelsInvolved ?? []).slice(0, 6).map((m) => String(m).slice(0, 80)),
      explanation: clampStr(d.explanation, 1000),
      evidenceNote: clampStr(d.evidenceNote, 500),
    })),
    rubric: (ev.rubric ?? []).slice(0, 6).map((r) => ({
      modelDisplayName: clampStr(r.modelDisplayName, 120),
      relevance: clampStr(r.relevance, 500),
      completeness: clampStr(r.completeness, 500),
      logicalConsistency: clampStr(r.logicalConsistency, 500),
      clarity: clampStr(r.clarity, 500),
      evidenceNote: clampStr(r.evidenceNote, 500),
      missingInformation: clampStr(r.missingInformation, 500),
    })),
    consolidatedAnswer: clampStr(ev.consolidatedAnswer, 12000),
    uncertaintyNotes: clampStr(ev.uncertaintyNotes, 2000),
    disclaimer: clampStr(ev.disclaimer, 500),
    latencyMs: Math.max(0, Math.round(Number(ev.latencyMs) || 0)),
  };
}

function sanitizeDebate(dbResult: DebateRunResult): Record<string, unknown> {
  return {
    initialResponses: sanitizeResponses(dbResult.initialResponses ?? []),
    rebuttalResponses: sanitizeResponses(dbResult.rebuttalResponses ?? []),
    verdict: sanitizeEvaluation(dbResult.verdict),
    roundsExecuted: Math.max(1, Math.round(Number(dbResult.roundsExecuted) || 1)),
    dailyUsed: Math.max(0, Math.round(Number(dbResult.dailyUsed) || 0)),
    dailyLimit: DAILY_LIMIT,
  };
}

function timestampToIso(val: unknown): string {
  if (val && typeof val === 'object' && 'toDate' in val && typeof (val as Timestamp).toDate === 'function') {
    return (val as Timestamp).toDate().toISOString();
  }
  return new Date().toISOString();
}

export async function ensureUserProfile(
  user: User,
  defaults?: { defaultTaskCategory?: ProfileTaskCategory; themePreference?: ProfileThemePreference }
): Promise<CloudUserProfile> {
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const data = snap.data() as Partial<CloudUserProfile>;
      const dayKey = todayKey();
      return {
        uid: user.uid,
        email: data.email || user.email || '',
        displayName: data.displayName || user.displayName || 'Workspace User',
        photoUrl: data.photoUrl,
        defaultTaskCategory: data.defaultTaskCategory || 'general',
        themePreference: data.themePreference || 'system',
        plan: 'Free Tier (Multi-Model)',
        dailyLimit: DAILY_LIMIT,
        dailyUsed: data.dailyDayKey === dayKey ? (data.dailyUsed ?? 0) : 0,
        dailyDayKey: dayKey,
      };
    }

    const dayKey = todayKey();
    const displayName = clampStr(
      user.displayName || user.email?.split('@')[0],
      MAX_DISPLAY_NAME,
      'NEXORA User'
    );
    const email = clampStr(user.email, 255, 'user@nexora.ai');
    const payload: Record<string, unknown> = {
      uid: user.uid,
      email,
      displayName,
      defaultTaskCategory: defaults?.defaultTaskCategory ?? 'general',
      themePreference: defaults?.themePreference ?? 'system',
      plan: 'Free Tier (Multi-Model)',
      dailyLimit: DAILY_LIMIT,
      dailyUsed: 0,
      dailyDayKey: dayKey,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (user.photoURL && user.photoURL.length <= 512) {
      payload.photoUrl = user.photoURL;
    }

    await setDoc(ref, payload);
    return {
      uid: user.uid,
      email,
      displayName,
      photoUrl: user.photoURL && user.photoURL.length <= 512 ? user.photoURL : undefined,
      defaultTaskCategory: (payload.defaultTaskCategory as ProfileTaskCategory) || 'general',
      themePreference: (payload.themePreference as ProfileThemePreference) || 'system',
      plan: 'Free Tier (Multi-Model)',
      dailyLimit: DAILY_LIMIT,
      dailyUsed: 0,
      dailyDayKey: dayKey,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateUserProfilePrefs(
  uid: string,
  prefs: {
    displayName: string;
    defaultTaskCategory: ProfileTaskCategory;
    themePreference: ProfileThemePreference;
  }
): Promise<void> {
  const path = `users/${uid}`;
  const ref = doc(db, 'users', uid);
  try {
    await updateDoc(ref, {
      displayName: clampStr(prefs.displayName, MAX_DISPLAY_NAME, 'NEXORA User'),
      defaultTaskCategory: prefs.defaultTaskCategory,
      themePreference: prefs.themePreference,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function syncUserDailyUsage(uid: string, dailyUsed: number): Promise<void> {
  const path = `users/${uid}`;
  const ref = doc(db, 'users', uid);
  try {
    await updateDoc(ref, {
      dailyUsed: Math.min(DAILY_LIMIT, Math.max(0, Math.round(dailyUsed))),
      dailyDayKey: todayKey(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function listCloudConversations(uid: string): Promise<SavedConversation[]> {
  const path = `users/${uid}/conversations`;
  try {
    const q = query(
      collection(db, path),
      where('ownerId', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(50)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        title: String(data.title ?? 'Untitled Session'),
        mode: (data.mode as SavedConversation['mode']) ?? 'ARENA',
        question: String(data.question ?? ''),
        responses: Array.isArray(data.responses) ? (data.responses as ProviderResponse[]) : [],
        documentAnswer: typeof data.documentAnswer === 'string' ? data.documentAnswer : undefined,
        evaluation: data.hasEvaluation && data.evaluation ? (data.evaluation as JudgeEvaluationResult) : null,
        debate: data.hasDebate && data.debate ? (data.debate as DebateRunResult) : null,
        pinned: Boolean(data.pinned),
        createdAt: timestampToIso(data.createdAt),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveCloudConversation(uid: string, conv: SavedConversation): Promise<void> {
  const safeId = sanitizeConvId(conv.id);
  const path = `users/${uid}/conversations/${safeId}`;
  const ref = doc(db, 'users', uid, 'conversations', safeId);
  try {
    const payload: Record<string, unknown> = {
      ownerId: uid,
      title: clampStr(conv.title, MAX_TITLE, 'Untitled Session'),
      mode: conv.mode,
      question: clampStr(conv.question, MAX_QUESTION, 'Untitled prompt'),
      responses: sanitizeResponses(conv.responses ?? []),
      hasEvaluation: Boolean(conv.evaluation),
      hasDebate: Boolean(conv.debate),
      pinned: Boolean(conv.pinned),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (typeof conv.documentAnswer === 'string' && conv.documentAnswer.length > 0) {
      payload.documentAnswer = conv.documentAnswer.slice(0, MAX_DOC_ANSWER);
    }
    if (conv.evaluation) {
      payload.evaluation = sanitizeEvaluation(conv.evaluation);
    }
    if (conv.debate) {
      payload.debate = sanitizeDebate(conv.debate);
    }
    await setDoc(ref, payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateCloudConversationMeta(
  uid: string,
  convId: string,
  patch: { title?: string; pinned?: boolean }
): Promise<void> {
  const safeId = sanitizeConvId(convId);
  const path = `users/${uid}/conversations/${safeId}`;
  const ref = doc(db, 'users', uid, 'conversations', safeId);
  try {
    const payload: Record<string, unknown> = {
      updatedAt: serverTimestamp(),
    };
    if (patch.title !== undefined) {
      payload.title = clampStr(patch.title, MAX_TITLE, 'Untitled Session');
    }
    if (patch.pinned !== undefined) {
      payload.pinned = Boolean(patch.pinned);
    }
    await updateDoc(ref, payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function attachCloudEvaluation(
  uid: string,
  convId: string,
  mode: 'JUDGE' | 'DEBATE',
  evaluation: JudgeEvaluationResult | null,
  debate: DebateRunResult | null
): Promise<void> {
  const safeId = sanitizeConvId(convId);
  const path = `users/${uid}/conversations/${safeId}`;
  const ref = doc(db, 'users', uid, 'conversations', safeId);
  try {
    const payload: Record<string, unknown> = {
      mode,
      hasEvaluation: Boolean(evaluation),
      hasDebate: Boolean(debate),
      updatedAt: serverTimestamp(),
    };
    if (evaluation) payload.evaluation = sanitizeEvaluation(evaluation);
    if (debate) payload.debate = sanitizeDebate(debate);
    await updateDoc(ref, payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteCloudConversation(uid: string, convId: string): Promise<void> {
  const safeId = sanitizeConvId(convId);
  const path = `users/${uid}/conversations/${safeId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'conversations', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function recordCloudUsageLogs(uid: string, entries: UsageLogInput[]): Promise<void> {
  if (entries.length === 0) return;
  const path = `users/${uid}/usageLogs`;
  try {
    const batch = writeBatch(db);
    entries.slice(0, 10).forEach((entry, idx) => {
      const logId = `log-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`;
      const ref = doc(db, 'users', uid, 'usageLogs', logId);
      const payload: Record<string, unknown> = {
        ownerId: uid,
        provider: clampStr(entry.provider, 40, 'unknown'),
        modelId: clampStr(entry.modelId, 120, 'unknown'),
        requestType: entry.requestType,
        outcome: entry.outcome,
        latencyMs: Math.max(0, Math.round(Number(entry.latencyMs) || 0)),
        inputTokens: Math.max(0, Math.round(Number(entry.inputTokens) || 0)),
        outputTokens: Math.max(0, Math.round(Number(entry.outputTokens) || 0)),
        createdAt: serverTimestamp(),
      };
      if (entry.errorCode) {
        payload.errorCode = clampStr(entry.errorCode, 80);
      }
      batch.set(ref, payload);
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function loadCloudUsageSummary(uid: string): Promise<CloudUsageSummary> {
  const logsPath = `users/${uid}/usageLogs`;
  try {
    const q = query(
      collection(db, logsPath),
      where('ownerId', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(100)
    );
    const snap = await getDocs(q);
    const byProviderMap = new Map<
      string,
      { provider: string; total: number; succeeded: number; failed: number; avgLatencyMs: number; _latSum: number }
    >();

    let totalSuccess = 0;
    let totalFailed = 0;
    let totalOutputTokens = 0;
    let dailyUsed = 0;
    const today = todayKey();

    const recentLogs = snap.docs.map((d, idx) => {
      const data = d.data();
      const provider = String(data.provider ?? 'unknown');
      const outcome = String(data.outcome ?? 'ERROR');
      const latencyMs = Number(data.latencyMs ?? 0);
      const inputTokens = Number(data.inputTokens ?? 0);
      const outputTokens = Number(data.outputTokens ?? 0);
      const timestamp = timestampToIso(data.createdAt);

      if (timestamp.slice(0, 10) === today) dailyUsed += 1;

      const bucket = byProviderMap.get(provider) ?? {
        provider,
        total: 0,
        succeeded: 0,
        failed: 0,
        avgLatencyMs: 0,
        _latSum: 0,
      };
      bucket.total += 1;
      bucket._latSum += latencyMs;
      totalOutputTokens += outputTokens;
      if (outcome === 'SUCCESS') {
        bucket.succeeded += 1;
        totalSuccess += 1;
      } else {
        bucket.failed += 1;
        totalFailed += 1;
      }
      byProviderMap.set(provider, bucket);

      return {
        id: idx + 1,
        timestamp,
        provider,
        modelId: String(data.modelId ?? ''),
        requestType: String(data.requestType ?? 'ARENA'),
        outcome,
        latencyMs,
        inputTokens,
        outputTokens,
        errorCode: typeof data.errorCode === 'string' ? data.errorCode : undefined,
      };
    });

    const byProvider = Array.from(byProviderMap.values()).map(({ _latSum, ...rest }) => ({
      ...rest,
      avgLatencyMs: rest.total > 0 ? Math.round(_latSum / rest.total) : 0,
    }));

    return {
      dailyUsed,
      dailyLimit: DAILY_LIMIT,
      totalCalls: recentLogs.length,
      totalSuccess,
      totalFailed,
      totalOutputTokens,
      byProvider,
      recentLogs: recentLogs.slice(0, 30),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, logsPath);
  }
}

export async function deleteAllUserCloudData(uid: string): Promise<void> {
  try {
    const convSnap = await getDocs(
      query(collection(db, `users/${uid}/conversations`), where('ownerId', '==', uid), limit(100))
    );
    const logSnap = await getDocs(
      query(collection(db, `users/${uid}/usageLogs`), where('ownerId', '==', uid), limit(100))
    );
    const batch = writeBatch(db);
    convSnap.docs.forEach((d) => batch.delete(d.ref));
    logSnap.docs.forEach((d) => batch.delete(d.ref));
    batch.delete(doc(db, 'users', uid));
    await batch.commit();

    if (auth.currentUser && auth.currentUser.uid === uid) {
      await deleteUser(auth.currentUser);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `users/${uid}`);
  }
}

export interface FirestoreBillingSyncInput {
  billingState: {
    ownerId: string;
    demoUsed: boolean;
    demoActivatedAt?: string;
    demoExpiresAt?: string;
    lastKnownTier: 'FREE' | 'PRO';
    lastBillingMode: 'free' | 'demo' | 'razorpay';
    lastStatus: 'FREE' | 'ACTIVE' | 'CANCELLED' | 'EXPIRED';
    lastExpiresAt?: string;
    lastReceiptSig?: string;
  };
  historyEvent: {
    eventId: string;
    ownerId: string;
    eventType: 'DEMO_ACTIVATED' | 'RAZORPAY_ACTIVATED' | 'RAZORPAY_RENEWED' | 'CANCELLED' | 'EXPIRED';
    paymentMode: 'DEMO' | 'RAZORPAY' | 'SYSTEM';
    planTier: 'FREE' | 'PRO';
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
  };
}

export interface StoredSubscriptionHistoryRecord {
  eventId: string;
  ownerId: string;
  eventType: 'DEMO_ACTIVATED' | 'RAZORPAY_ACTIVATED' | 'RAZORPAY_RENEWED' | 'CANCELLED' | 'EXPIRED';
  paymentMode: 'DEMO' | 'RAZORPAY' | 'SYSTEM';
  planTier: 'FREE' | 'PRO';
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

export async function persistBillingSyncToFirestore(
  uid: string,
  syncPayload: FirestoreBillingSyncInput
): Promise<void> {
  if (!uid || syncPayload.billingState.ownerId !== uid || syncPayload.historyEvent.ownerId !== uid) {
    return;
  }
  const safeEventId = sanitizeConvId(syncPayload.historyEvent.eventId);
  const statePath = `users/${uid}/billingState/current`;
  const historyPath = `users/${uid}/subscriptionHistory/${safeEventId}`;
  try {
    const stateRef = doc(db, 'users', uid, 'billingState', 'current');
    const existingState = await getDoc(stateRef);
    const prevDemoUsed = existingState.exists() && existingState.data().demoUsed === true;
    const mergedDemoUsed = prevDemoUsed || syncPayload.billingState.demoUsed === true;

    const stateDoc: Record<string, unknown> = {
      ownerId: uid,
      demoUsed: mergedDemoUsed,
      lastKnownTier: syncPayload.billingState.lastKnownTier,
      lastBillingMode: syncPayload.billingState.lastBillingMode,
      lastStatus: syncPayload.billingState.lastStatus,
      updatedAt: serverTimestamp(),
    };
    if (!existingState.exists()) {
      stateDoc.createdAt = serverTimestamp();
    }
    if (syncPayload.billingState.demoActivatedAt) {
      stateDoc.demoActivatedAt = clampStr(syncPayload.billingState.demoActivatedAt, 40);
    }
    if (syncPayload.billingState.demoExpiresAt) {
      stateDoc.demoExpiresAt = clampStr(syncPayload.billingState.demoExpiresAt, 40);
    }
    if (syncPayload.billingState.lastExpiresAt) {
      stateDoc.lastExpiresAt = clampStr(syncPayload.billingState.lastExpiresAt, 40);
    }
    if (syncPayload.billingState.lastReceiptSig && /^[a-f0-9]+$/i.test(syncPayload.billingState.lastReceiptSig)) {
      stateDoc.lastReceiptSig = syncPayload.billingState.lastReceiptSig.toLowerCase().slice(0, 128);
    }

    const ev = syncPayload.historyEvent;
    const historyDoc: Record<string, unknown> = {
      ownerId: uid,
      eventType: ev.eventType,
      paymentMode: ev.paymentMode,
      planTier: ev.planTier,
      status: ev.status,
      amountInr: ev.amountInr === 20 ? 20 : 0,
      currency: 'INR',
      activatedAt: clampStr(ev.activatedAt, 40, new Date().toISOString()),
      serverReceiptSig: ev.serverReceiptSig.toLowerCase().slice(0, 64),
      createdAt: serverTimestamp(),
    };
    if (ev.orderId) historyDoc.orderId = clampStr(ev.orderId, 128);
    if (ev.paymentId) historyDoc.paymentId = clampStr(ev.paymentId, 128);
    if (ev.expiresAt) historyDoc.expiresAt = clampStr(ev.expiresAt, 40);
    if (ev.cancelledAt) historyDoc.cancelledAt = clampStr(ev.cancelledAt, 40);
    if (ev.note) historyDoc.note = clampStr(ev.note, 280);

    const batch = writeBatch(db);
    if (existingState.exists()) {
      batch.update(stateRef, stateDoc);
    } else {
      batch.set(stateRef, stateDoc);
    }
    batch.set(doc(db, 'users', uid, 'subscriptionHistory', safeEventId), historyDoc);
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `${statePath} | ${historyPath}`);
  }
}

export async function listCloudSubscriptionHistory(
  uid: string
): Promise<StoredSubscriptionHistoryRecord[]> {
  const path = `users/${uid}/subscriptionHistory`;
  try {
    const q = query(
      collection(db, path),
      where('ownerId', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(25)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        eventId: d.id,
        ownerId: String(data.ownerId ?? uid),
        eventType: data.eventType as StoredSubscriptionHistoryRecord['eventType'],
        paymentMode: data.paymentMode as StoredSubscriptionHistoryRecord['paymentMode'],
        planTier: data.planTier as 'FREE' | 'PRO',
        status: data.status as 'ACTIVE' | 'CANCELLED' | 'EXPIRED',
        amountInr: Number(data.amountInr ?? 0),
        currency: 'INR',
        orderId: typeof data.orderId === 'string' ? data.orderId : undefined,
        paymentId: typeof data.paymentId === 'string' ? data.paymentId : undefined,
        activatedAt: String(data.activatedAt ?? timestampToIso(data.createdAt)),
        expiresAt: typeof data.expiresAt === 'string' ? data.expiresAt : undefined,
        cancelledAt: typeof data.cancelledAt === 'string' ? data.cancelledAt : undefined,
        note: typeof data.note === 'string' ? data.note : undefined,
        serverReceiptSig: String(data.serverReceiptSig ?? ''),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}
