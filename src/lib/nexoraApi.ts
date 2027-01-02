import { apiFetch, apiJson, isRemoteBackendConfigured } from './apiClient';

export type TaskCategory =
  | 'general'
  | 'coding'
  | 'education'
  | 'writing'
  | 'summarization'
  | 'reasoning';

export interface UserProfileDto {
  id: string;
  firebaseUid?: string | null;
  fullName: string;
  email: string;
  photoUrl?: string | null;
  emailVerified?: boolean;
  authProvider?: string | null;
  theme: 'light' | 'dark' | 'system';
  plan?: string;
  roles?: string[];
  usage?: { used: number; limit: number };
  persistenceMode?: string;
}

export interface DocumentSummaryDto {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256Checksum: string;
  extractionStatus: 'PENDING' | 'READY' | 'FAILED';
  chunkCount: number;
  summaryText?: string | null;
  createdAt: string;
}

export interface DocumentUploadResponse {
  document: DocumentSummaryDto;
  truncated: boolean;
  previewText: string;
}

export interface DocumentAnalyzeResponse {
  filename: string;
  answer: string;
  retrievalMode?: string;
  chunkCount: number;
  latencyMs: number;
  modelUsed: string;
  usage?: { used: number; limit: number };
  conversationId?: string;
  messageId?: string;
}

export interface ResearchHitDto {
  url: string;
  title: string;
  snippet: string;
  retrievedAt: string;
}

export interface ResearchSearchResponse {
  providerUsed: string;
  query: string;
  blockedUnsafeUrls: number;
  sources: ResearchHitDto[];
  untrustedContextBlock: string;
  dailyUsed: number;
  dailyLimit: number;
}

export interface ConversationDto {
  id: string;
  title: string;
  mode: 'ARENA' | 'COMPARISON' | 'DEBATE' | 'DOCUMENT_QA' | 'MULTI_AGENT';
  folderLabel?: string | null;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ConversationModelResponseDto {
  id: string;
  modelId: string;
  provider: string;
  modelDisplayName: string;
  roundNumber: number;
  status: 'SUCCESS' | 'PARTIAL' | 'CANCELLED' | 'TIMEOUT' | 'RATE_LIMITED' | 'ERROR';
  text?: string | null;
  errorCode?: string | null;
  latencyMs: number;
  inputTokens?: number | null;
  outputTokens?: number | null;
  favorite: boolean;
  createdAt: string;
}

export interface ConversationDisagreementDto {
  id: string;
  topic: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH';
  type: 'CONTRADICTION' | 'UNSUPPORTED_CLAIM' | 'SCOPE_GAP' | 'TONE_DIFF';
  explanation: string;
  evidenceNote: string;
  modelsInvolved: string[];
}

export interface ConversationEvaluationDto {
  id: string;
  judgeModelId: string;
  judgeModelName: string;
  evaluationType: 'JUDGE' | 'DEBATE_VERDICT';
  similarities: string[];
  disagreements: ConversationDisagreementDto[];
  rubric: {
    modelDisplayName: string;
    relevance: string;
    completeness: string;
    logicalConsistency: string;
    clarity: string;
    evidenceNote: string;
    missingInformation: string;
  }[];
  consolidatedAnswer: string;
  uncertaintyNotes: string;
  disclaimer: string;
  createdAt: string;
}

export interface ConversationMessageDetailDto {
  id: string;
  senderType: 'USER' | 'SYSTEM';
  taskCategory: string;
  content: string;
  documentId?: string | null;
  createdAt: string;
  responses: ConversationModelResponseDto[];
  evaluations: ConversationEvaluationDto[];
}

export interface ConversationDetailResponseDto {
  conversation: ConversationDto;
  messages: ConversationMessageDetailDto[];
}

export interface PagedResponseDto<T> {
  content: T[];
  page: number;
  size: number;
  totalElements: number;
  totalPages: number;
}

export interface ProviderSettingDto {
  providerKey: string;
  displayName: string;
  hasApiKey: boolean;
  apiKeyLast4?: string | null;
  keyVersion: number;
  customBaseUrl?: string | null;
  dailyReqLimit: number;
  enabled: boolean;
}

export interface UsageSummaryDto {
  dailyUsed: number;
  dailyLimit: number;
  totalCalls: number;
  totalSuccess: number;
  totalFailed: number;
  totalInputTokens?: number;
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

export type MultiAgentStrategy =
  | 'PARALLEL'
  | 'DEBATE'
  | 'SEQUENTIAL'
  | 'CONSENSUS'
  | 'RESEARCH_ASSISTED';

export interface MultiAgentCostDto {
  status: 'UNKNOWN' | 'ESTIMATED' | 'ACTUAL';
  display: string;
  minUsd?: number | null;
  maxUsd?: number | null;
  amount?: number | null;
}

export interface MultiAgentPlannedSlotDto {
  agentSlot: number;
  roleKey: string;
  roleDisplayName: string;
  purpose: string;
  modelCode: string;
  providerKey: string;
  systemPromptVersion: string;
  maxOutputTokens: number;
  temperature: number;
  modelReused: boolean;
}

export interface MultiAgentPlannedStageDto {
  stageIndex: number;
  stageName: string;
  roundNumber: number;
  parallel: boolean;
  requiresPeerOutputs: boolean;
  finalSynthesisStage: boolean;
  slots: MultiAgentPlannedSlotDto[];
}

export interface MultiAgentPlanDto {
  strategy: MultiAgentStrategy;
  agentCount: number;
  stages: MultiAgentPlannedStageDto[];
  plannedCalls: number;
  maxCalls: number;
  maxRounds: number;
  tokenBudget: number;
  maxSessionDurationMs: number;
  maxStageDurationMs: number;
  perCallTimeoutSeconds: number;
  modelReuseCount: number;
  quotaUnitsReserved: number;
  cost: MultiAgentCostDto;
  warnings: string[];
}

export interface MultiAgentExecutionDto {
  id: string;
  sessionId: string;
  parentExecutionId?: string | null;
  agentSlot: number;
  roleKey: string;
  stageIndex: number;
  roundNumber: number;
  providerId: string;
  modelId: string;
  status: string;
  outputText?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  cost: MultiAgentCostDto;
  latencyMs?: number | null;
  ttftMs?: number | null;
  fallbackUsed: boolean;
  retryCount: number;
  errorCode?: string | null;
  errorMessage?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
}

export interface MultiAgentEvidenceLinkDto {
  agentExecutionId?: string | null;
  sourceType: 'RESEARCH_SOURCE' | 'DOCUMENT_CHUNK' | 'AGENT_EXECUTION';
  sourceId: string;
  citationLabel: string;
}

export interface MultiAgentSessionSummaryDto {
  id: string;
  conversationId: string;
  messageId: string;
  strategy: MultiAgentStrategy;
  status: string;
  requestedAgents: number;
  maxCalls: number;
  callsExecuted: number;
  maxRounds: number;
  roundsExecuted: number;
  inputTokensTotal: number;
  outputTokensTotal: number;
  quotaReserved: number;
  quotaCharged: number;
  cost: MultiAgentCostDto;
  finalAnswerPreview?: string | null;
  durationMs?: number | null;
  startedAt?: string | null;
  completedAt?: string | null;
  createdAt: string;
}

export interface MultiAgentSessionDetailDto {
  id: string;
  conversationId: string;
  messageId: string;
  strategy: MultiAgentStrategy;
  status: string;
  requestedAgents: number;
  maxCalls: number;
  callsExecuted: number;
  maxRounds: number;
  roundsExecuted: number;
  tokenBudget: number;
  inputTokensTotal: number;
  outputTokensTotal: number;
  quotaReserved: number;
  quotaCharged: number;
  cost: MultiAgentCostDto;
  finalAnswer?: string | null;
  uncertaintyNotes?: string | null;
  errorSummary?: string | null;
  durationMs?: number | null;
  startedAt?: string | null;
  completedAt?: string | null;
  createdAt?: string | null;
  executions: MultiAgentExecutionDto[];
  evidenceLinks: MultiAgentEvidenceLinkDto[];
}

export interface MultiAgentRequestPayload {
  prompt: string;
  strategy: MultiAgentStrategy;
  agentCount: 2 | 4 | 6 | 8;
  conversationId?: string;
  documentId?: string;
  preferLowCost?: boolean;
  modelIds?: string[];
  maxTokenBudget?: number;
  maxCalls?: number;
  maxDurationMs?: number;
  clientRequestId?: string;
}

export const nexoraApi = {
  isRemoteBackendConfigured,

  // Auth & Profile
  syncAuth: () =>
    apiJson<UserProfileDto>('/api/v1/auth/sync', { method: 'POST' }, { fallbackError: 'Unable to sync account.' }),

  getMe: () =>
    apiJson<UserProfileDto>('/api/v1/auth/me', {}, { fallbackError: 'Unable to load current account.' }),

  getProfile: () =>
    apiJson<UserProfileDto>('/api/v1/profile', {}, { fallbackError: 'Unable to load profile.' }),

  updateProfile: (payload: { fullName?: string; theme?: 'light' | 'dark' | 'system' }) =>
    apiJson<UserProfileDto>('/api/v1/profile', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  deleteProfile: (confirmed: boolean) =>
    apiJson<{ deleted: boolean; deletionStatus?: string; remoteDeleteStatus?: string; message: string }>(
      '/api/v1/profile',
      {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed }),
      }
    ),

  // Providers & Settings
  getProviders: (forceRefresh = false) =>
    apiJson<{ providers: unknown[]; maxAgents?: number; usage?: { used: number; limit: number } }>(
      forceRefresh ? '/api/v1/providers?refresh=true' : '/api/v1/providers'
    ),

  listProviderSettings: () =>
    apiJson<{ settings: ProviderSettingDto[]; encryptionConfigured: boolean }>('/api/v1/settings/providers'),

  upsertProviderSetting: (
    providerKey: string,
    payload: { apiKey?: string; customBaseUrl?: string; dailyReqLimit?: number; enabled?: boolean }
  ) =>
    apiJson<ProviderSettingDto>(`/api/v1/settings/providers/${encodeURIComponent(providerKey)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  deleteProviderSetting: (providerKey: string) =>
    apiJson<{ deleted: boolean; providerKey: string }>(
      `/api/v1/settings/providers/${encodeURIComponent(providerKey)}`,
      { method: 'DELETE' }
    ),

  // Arena
  askArena: <T = unknown>(payload: {
    prompt: string;
    taskCategory: TaskCategory;
    modelIds?: string[];
    autoRoute?: boolean;
    idempotencyKey?: string;
    maxAgents?: number;
    requireVision?: boolean;
    fallbackEnabled?: boolean;
    conversationId?: string;
  }) =>
    apiJson<T>('/api/v1/arena/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  streamArena: (
    payload: {
      prompt: string;
      taskCategory: TaskCategory;
      modelIds?: string[];
      autoRoute?: boolean;
      idempotencyKey?: string;
      maxAgents?: number;
      requireVision?: boolean;
      fallbackEnabled?: boolean;
      conversationId?: string;
    },
    signal?: AbortSignal
  ) =>
    apiFetch('/api/v1/arena/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify(payload),
    }),

  // Judge & Debate
  evaluateJudge: <T = unknown>(payload: {
    question: string;
    responses: unknown[];
    judgeModelId: string;
    conversationId?: string;
    messageId?: string;
  }) =>
    apiJson<T>('/api/v1/evaluations/judge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  runDebate: <T = unknown>(payload: {
    question: string;
    initialResponses: unknown[];
    judgeModelId: string;
    conversationId?: string;
    messageId?: string;
  }) =>
    apiJson<T>('/api/v1/debate/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  // Research
  searchResearch: (payload: { query: string; conversationId?: string; maxResults?: number }) =>
    apiJson<ResearchSearchResponse>('/api/v1/research/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  listResearchSources: (limit = 20) =>
    apiJson<unknown[]>(`/api/v1/research/sources?limit=${encodeURIComponent(String(limit))}`),

  // Documents
  uploadDocument: (file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    return apiJson<DocumentUploadResponse>(
      '/api/v1/documents/upload',
      { method: 'POST', body: formData },
      { fallbackError: 'Document upload failed.' }
    );
  },

  listDocuments: (page = 0, size = 20) =>
    apiJson<PagedResponseDto<DocumentSummaryDto>>(
      `/api/v1/documents?page=${encodeURIComponent(String(page))}&size=${encodeURIComponent(String(size))}`
    ),

  getDocument: (id: string) =>
    apiJson<DocumentSummaryDto>(`/api/v1/documents/${encodeURIComponent(id)}`),

  askDocument: (id: string, payload: { mode: 'summarize' | 'qa'; question: string }) =>
    apiJson<DocumentAnalyzeResponse>(`/api/v1/documents/${encodeURIComponent(id)}/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  analyzeDocument: (payload: {
    filename: string;
    mimeType: string;
    mode: 'summarize' | 'qa';
    question: string;
    textContent?: string;
    pdfBase64?: string;
    documentId?: string;
  }) =>
    apiJson<DocumentAnalyzeResponse>('/api/v1/documents/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  deleteDocument: (id: string) =>
    apiJson<{ deleted: boolean }>(`/api/v1/documents/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // Conversations
  listConversations: (page = 0, size = 20, q?: string) => {
    const params = new URLSearchParams({ page: String(page), size: String(size) });
    if (q?.trim()) params.set('q', q.trim());
    return apiJson<PagedResponseDto<ConversationDto>>(`/api/v1/conversations?${params.toString()}`);
  },

  getConversationDetail: (id: string) =>
    apiJson<ConversationDetailResponseDto>(`/api/v1/conversations/${encodeURIComponent(id)}/detail`),

  createConversation: (payload: {
    title: string;
    mode?: ConversationDto['mode'];
    folderLabel?: string;
    pinned?: boolean;
  }) =>
    apiJson<ConversationDto>('/api/v1/conversations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  updateConversation: (
    id: string,
    payload: { title?: string; folderLabel?: string; pinned?: boolean }
  ) =>
    apiJson<ConversationDto>(`/api/v1/conversations/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  deleteConversation: (id: string) =>
    apiJson<{ deleted: boolean }>(`/api/v1/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // Usage
  getUsageSummary: () =>
    apiJson<UsageSummaryDto>('/api/v1/usage/summary', {}, { fallbackError: 'Unable to load usage analytics right now.' }),

  // Multi-Agent Studio
  planMultiAgent: (payload: MultiAgentRequestPayload) =>
    apiJson<MultiAgentPlanDto>('/api/v1/multi-agent/plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  runMultiAgent: (payload: MultiAgentRequestPayload) =>
    apiJson<MultiAgentSessionDetailDto>('/api/v1/multi-agent/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  streamMultiAgent: (payload: MultiAgentRequestPayload, signal?: AbortSignal) =>
    apiFetch('/api/v1/multi-agent/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify(payload),
    }),

  cancelMultiAgentSession: (sessionId: string) =>
    apiJson<{ cancelled: boolean; sessionId: string }>(
      `/api/v1/multi-agent/sessions/${encodeURIComponent(sessionId)}/cancel`,
      { method: 'POST' }
    ),

  listMultiAgentSessions: (page = 0, size = 20, conversationId?: string) => {
    const params = new URLSearchParams({ page: String(page), size: String(size) });
    if (conversationId?.trim()) params.set('conversationId', conversationId.trim());
    return apiJson<PagedResponseDto<MultiAgentSessionSummaryDto>>(
      `/api/v1/multi-agent/sessions?${params.toString()}`
    );
  },

  getMultiAgentSession: (sessionId: string) =>
    apiJson<MultiAgentSessionDetailDto>(`/api/v1/multi-agent/sessions/${encodeURIComponent(sessionId)}`),

  deleteMultiAgentSession: (sessionId: string) =>
    apiJson<{ deleted: boolean }>(`/api/v1/multi-agent/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    }),

  // Plans & Billing (Free ₹0 / Pro ₹20 INR per month — Demo Mode & Razorpay Mode)
  getPlans: () =>
    apiJson<{
      plans: unknown[];
      authenticated?: boolean;
      currentTier: 'FREE' | 'PRO';
      billingMode: string;
      subscriptionStatus?: 'FREE' | 'ACTIVE' | 'CANCELLED' | 'EXPIRED';
      demoUsed?: boolean;
      demoEligible?: boolean;
      demoActivatedAt?: string;
      demoExpiresAt?: string;
      razorpayConfigured: boolean;
      razorpayMode?: 'unconfigured' | 'test' | 'live' | 'invalid-prefix';
      webhookConfigured?: boolean;
      subscription?: {
        mode?: 'demo' | 'razorpay';
        status?: 'ACTIVE' | 'CANCELLED' | 'EXPIRED';
        paymentId: string;
        orderId: string;
        activatedAt: string;
        expiresAt: string;
        cancelledAt?: string;
        amountInr: number;
      } | null;
      history?: {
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
      }[];
      usage: { used: number; limit: number };
      mediaUsage: {
        ttsUsed: number;
        ttsLimit: number;
        transcribeUsed: number;
        transcribeLimit: number;
        visionUsed: number;
        visionLimit: number;
        visualUsed: number;
        visualLimit: number;
        imageGenUsed?: number;
        imageGenLimit?: number;
      };
    }>('/api/v1/plans'),

  activateDemoPro: () =>
    apiJson<{
      upgraded: boolean;
      demoActivation: boolean;
      checkoutRequired: boolean;
      currentTier: 'PRO';
      billingMode: string;
      subscriptionStatus: 'ACTIVE';
      demoUsed: boolean;
      demoEligible: boolean;
      subscription?: {
        mode?: 'demo' | 'razorpay';
        status?: 'ACTIVE' | 'CANCELLED' | 'EXPIRED';
        paymentId: string;
        orderId: string;
        activatedAt: string;
        expiresAt: string;
        amountInr: number;
      } | null;
      history?: {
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
      }[];
      usage?: { used: number; limit: number };
      mediaUsage?: {
        ttsUsed: number;
        ttsLimit: number;
        transcribeUsed: number;
        transcribeLimit: number;
        visionUsed: number;
        visionLimit: number;
        visualUsed: number;
        visualLimit: number;
        imageGenUsed?: number;
        imageGenLimit?: number;
      };
      firestoreSync?: import('./firestoreStore').FirestoreBillingSyncInput;
      message: string;
    }>('/api/v1/plans/demo/activate', { method: 'POST' }),

  upgradeToPro: (mode: 'razorpay' | 'demo' = 'razorpay') =>
    apiJson<{
      upgraded?: boolean;
      demoActivation?: boolean;
      previewActivation?: boolean;
      checkoutRequired?: boolean;
      keyId?: string;
      orderId?: string;
      amountPaise?: number;
      currency?: string;
      priceInr?: number;
      currentTier?: 'PRO';
      billingMode?: string;
      subscriptionStatus?: 'FREE' | 'ACTIVE' | 'CANCELLED' | 'EXPIRED';
      demoUsed?: boolean;
      demoEligible?: boolean;
      subscription?: {
        mode?: 'demo' | 'razorpay';
        status?: 'ACTIVE' | 'CANCELLED' | 'EXPIRED';
        paymentId: string;
        orderId: string;
        activatedAt: string;
        expiresAt: string;
        amountInr: number;
      } | null;
      usage?: { used: number; limit: number };
      mediaUsage?: {
        ttsUsed: number;
        ttsLimit: number;
        transcribeUsed: number;
        transcribeLimit: number;
        visionUsed: number;
        visionLimit: number;
        visualUsed: number;
        visualLimit: number;
        imageGenUsed?: number;
        imageGenLimit?: number;
      };
      firestoreSync?: import('./firestoreStore').FirestoreBillingSyncInput;
      message?: string;
    }>('/api/v1/plans/upgrade', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode }),
    }),

  verifyProPayment: (payload: {
    razorpay_order_id: string;
    razorpay_payment_id: string;
    razorpay_signature: string;
  }) =>
    apiJson<{
      verified: boolean;
      alreadyProcessed?: boolean;
      currentTier: 'PRO';
      billingMode: string;
      subscriptionStatus?: 'FREE' | 'ACTIVE' | 'CANCELLED' | 'EXPIRED';
      demoUsed?: boolean;
      demoEligible?: boolean;
      subscription?: {
        mode?: 'demo' | 'razorpay';
        status?: 'ACTIVE' | 'CANCELLED' | 'EXPIRED';
        paymentId: string;
        orderId: string;
        activatedAt: string;
        expiresAt: string;
        amountInr: number;
      } | null;
      history?: {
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
      }[];
      usage?: { used: number; limit: number };
      mediaUsage?: {
        ttsUsed: number;
        ttsLimit: number;
        transcribeUsed: number;
        transcribeLimit: number;
        visionUsed: number;
        visionLimit: number;
        visualUsed: number;
        visualLimit: number;
        imageGenUsed?: number;
        imageGenLimit?: number;
      };
      firestoreSync?: import('./firestoreStore').FirestoreBillingSyncInput;
      message?: string;
    }>('/api/v1/plans/verify-payment', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  cancelSubscription: () =>
    apiJson<{
      cancelled: boolean;
      downgraded: boolean;
      currentTier: 'FREE';
      billingMode: string;
      subscriptionStatus: 'CANCELLED';
      demoUsed?: boolean;
      demoEligible?: boolean;
      subscription?: {
        mode?: 'demo' | 'razorpay';
        status?: 'ACTIVE' | 'CANCELLED' | 'EXPIRED';
        paymentId: string;
        orderId: string;
        activatedAt: string;
        expiresAt: string;
        cancelledAt?: string;
        amountInr: number;
      } | null;
      history?: {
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
      }[];
      usage?: { used: number; limit: number };
      mediaUsage?: {
        ttsUsed: number;
        ttsLimit: number;
        transcribeUsed: number;
        transcribeLimit: number;
        visionUsed: number;
        visionLimit: number;
        visualUsed: number;
        visualLimit: number;
        imageGenUsed?: number;
        imageGenLimit?: number;
      };
      firestoreSync?: import('./firestoreStore').FirestoreBillingSyncInput;
      message?: string;
    }>('/api/v1/plans/cancel', { method: 'POST' }),

  downgradeToFree: () =>
    apiJson<{
      downgraded: boolean;
      cancelled?: boolean;
      currentTier: 'FREE';
      billingMode: string;
      subscriptionStatus?: 'CANCELLED' | 'FREE';
      demoUsed?: boolean;
      demoEligible?: boolean;
      usage?: { used: number; limit: number };
      mediaUsage?: {
        ttsUsed: number;
        ttsLimit: number;
        transcribeUsed: number;
        transcribeLimit: number;
        visionUsed: number;
        visionLimit: number;
        visualUsed: number;
        visualLimit: number;
        imageGenUsed?: number;
        imageGenLimit?: number;
      };
      firestoreSync?: import('./firestoreStore').FirestoreBillingSyncInput;
      message?: string;
    }>('/api/v1/plans/downgrade', { method: 'POST' }),

  getSubscriptionHistory: () =>
    apiJson<{
      currentTier: 'FREE' | 'PRO';
      billingMode: string;
      subscriptionStatus: 'FREE' | 'ACTIVE' | 'CANCELLED' | 'EXPIRED';
      demoUsed: boolean;
      demoEligible: boolean;
      subscription: {
        mode?: 'demo' | 'razorpay';
        status?: 'ACTIVE' | 'CANCELLED' | 'EXPIRED';
        paymentId: string;
        orderId: string;
        activatedAt: string;
        expiresAt: string;
        cancelledAt?: string;
        amountInr: number;
      } | null;
      history: import('./firestoreStore').StoredSubscriptionHistoryRecord[];
    }>('/api/v1/plans/history'),

  // Media Studio (Visual Explanations, Audio TTS, Transcription & Free-tier Vision Analysis)
  generateVisualExplanation: (payload: {
    topic: string;
    preferredType?: VisualDiagramType | 'auto';
  }) =>
    apiJson<{
      blueprint: VisualExplanationBlueprint;
      modelUsed: string;
      latencyMs: number;
      mediaUsage?: {
        ttsUsed: number;
        ttsLimit: number;
        transcribeUsed: number;
        transcribeLimit: number;
        visionUsed: number;
        visionLimit: number;
        visualUsed: number;
        visualLimit: number;
        imageGenUsed?: number;
        imageGenLimit?: number;
      };
    }>('/api/v1/media/visualize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  generateSpeech: (payload: {
    mode: 'single' | 'multi';
    text?: string;
    voice?: string;
    language?: string;
    style?: string;
    speakers?: { speaker: string; voice: string; style?: string; text: string }[];
  }) =>
    apiJson<{
      audioBase64: string;
      mimeType: string;
      modelUsed: string;
      mode: 'single' | 'multi';
      latencyMs: number;
      charCount: number;
      mediaUsage?: {
        ttsUsed: number;
        ttsLimit: number;
        transcribeUsed: number;
        transcribeLimit: number;
        visionUsed: number;
        visionLimit: number;
        visualUsed: number;
        visualLimit: number;
        imageGenUsed?: number;
        imageGenLimit?: number;
      };
    }>('/api/v1/media/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  transcribeAudio: (payload: { audioBase64: string; mimeType: string; promptHint?: string }) =>
    apiJson<{
      transcript: string;
      modelUsed: string;
      latencyMs: number;
      bytesProcessed: number;
      mediaUsage?: {
        ttsUsed: number;
        ttsLimit: number;
        transcribeUsed: number;
        transcribeLimit: number;
        visionUsed: number;
        visionLimit: number;
        visualUsed: number;
        visualLimit: number;
        imageGenUsed?: number;
        imageGenLimit?: number;
      };
    }>('/api/v1/media/transcribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  analyzeImage: (payload: { imageBase64: string; mimeType: string; prompt: string }) =>
    apiJson<{
      answer: string;
      modelUsed: string;
      latencyMs: number;
      bytesProcessed: number;
      mediaUsage?: {
        ttsUsed: number;
        ttsLimit: number;
        transcribeUsed: number;
        transcribeLimit: number;
        visionUsed: number;
        visionLimit: number;
        visualUsed: number;
        visualLimit: number;
        imageGenUsed?: number;
        imageGenLimit?: number;
      };
    }>('/api/v1/media/image-analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  generateFreeImage: (payload: {
    prompt: string;
    aspectRatio?: ImageAspectRatio;
    style?: ImageStylePreset;
    seed?: number;
  }) =>
    apiJson<{
      imageBase64: string;
      mimeType: string;
      providerUsed: 'pollinations' | 'ai-horde';
      width: number;
      height: number;
      latencyMs: number;
      seed: number;
      enhancedPrompt: string;
      mediaUsage?: {
        ttsUsed: number;
        ttsLimit: number;
        transcribeUsed: number;
        transcribeLimit: number;
        visionUsed: number;
        visionLimit: number;
        visualUsed: number;
        visualLimit: number;
        imageGenUsed?: number;
        imageGenLimit?: number;
      };
    }>('/api/v1/media/image-generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  searchReferenceImages: (payload: { query: string; limit?: number }) =>
    apiJson<{
      query: string;
      hits: ReferenceImageHit[];
    }>('/api/v1/media/image-search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
};

export type ImageAspectRatio = '1:1' | '16:9' | '9:16' | '4:3';

export type ImageStylePreset =
  | 'photorealistic'
  | 'digital-art'
  | 'illustration'
  | 'infographic'
  | 'logo'
  | '3d-render';

export interface ReferenceImageHit {
  title: string;
  description: string;
  thumbnailUrl: string;
  fullImageUrl: string;
  pageUrl: string;
  source: 'Wikimedia / Wikipedia';
}

export type VisualDiagramType =
  | 'flowchart'
  | 'architecture'
  | 'timeline'
  | 'concept_map'
  | 'comparison'
  | 'bar_chart';

export interface VisualNode {
  id: string;
  label: string;
  subtitle: string;
  detail: string;
  group: 'input' | 'process' | 'decision' | 'output' | 'storage' | 'external';
  step: number;
}

export interface VisualEdge {
  from: string;
  to: string;
  label: string;
}

export interface VisualChartDatum {
  label: string;
  value: number;
  note: string;
}

export interface VisualComparisonRow {
  criterion: string;
  leftValue: string;
  rightValue: string;
}

export interface VisualExplanationBlueprint {
  diagramType: VisualDiagramType;
  title: string;
  summary: string;
  unit?: string;
  leftTitle?: string;
  rightTitle?: string;
  nodes: VisualNode[];
  edges: VisualEdge[];
  chartData: VisualChartDatum[];
  comparisonRows: VisualComparisonRow[];
  keyTakeaways: string[];
}
