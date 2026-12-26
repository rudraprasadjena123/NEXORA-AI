export interface ArchitectureLayer {
  step: string;
  title: string;
  technology: string;
  responsibilities: string[];
}

export const ARCHITECTURE_LAYERS: ArchitectureLayer[] = [
  {
    step: '01',
    title: 'Client Workspace',
    technology: 'React 19 · Vite · TypeScript · Tailwind CSS · TanStack Query · Recharts',
    responsibilities: [
      'Responsive desktop, tablet, and mobile layouts with synchronized Light / Dark modes',
      'Side-by-side AI Arena cards, disagreement highlights, and SSE streaming display',
      'Zero secret keys in browser storage; short-lived JWT in memory with HttpOnly refresh cookie',
    ],
  },
  {
    step: '02',
    title: 'API Gateway & Security Filter',
    technology: 'Spring Security · JWT (HS256/RS256) · Bucket4j · Bean Validation',
    responsibilities: [
      'Stateless JWT validation, CORS origin allow-listing, and security response headers',
      'Per-user and per-IP rate limiting before requests reach provider quotas',
      'Global RFC 7807 ProblemDetail exception handler that hides internal stack traces',
    ],
  },
  {
    step: '03',
    title: 'Application Services & Orchestration',
    technology: 'Spring Boot 3.x · Java 21 Virtual Threads · ModelRouter · Apache Tika',
    responsibilities: [
      'Parallel fan-out across selected providers with explicit per-call timeouts',
      'AI Judge synthesis, contradiction extraction, and bounded Debate rebuttal round',
      'Document validation (magic bytes + size limit), text extraction, and chunking',
    ],
  },
  {
    step: '04',
    title: 'Modular Provider Adapters',
    technology: 'AIProvider Interface · GeminiProvider · GroqProvider · OllamaProvider',
    responsibilities: [
      'Strict official REST/SDK integration with no scraping or unofficial clients',
      'Adapter stubs ready for future OpenAI and Anthropic Claude registration',
      'Transient-only retry policy (429/503 with jittered backoff); returns partial results on single-provider failure',
    ],
  },
  {
    step: '05',
    title: 'Persistence & Observability',
    technology: 'MySQL 8 (InnoDB) · Flyway · HikariCP · Spring Actuator',
    responsibilities: [
      '17 normalized relational tables with strict foreign keys, composite indexes, and UTC timestamps',
      'AES-256-GCM encrypted user API keys; append-only usage_logs for quota audits',
      'Health endpoints (/actuator/health) and provider availability tracking',
    ],
  },
];

export const AI_PROVIDER_INTERFACE_SNIPPET = `package ai.nexora.ai.provider;

public interface AIProvider {
    String providerKey(); // "gemini", "groq", "ollama"

    ProviderCapabilities capabilities();

    CompletableFuture<ProviderResponse> generate(ProviderRequest request);

    void stream(ProviderRequest request, StreamObserver observer);

    ProviderHealth checkAvailability(UserProviderConfig config);

    List<ModelMetadata> listAvailableModels(UserProviderConfig config);

    ProviderError normalizeError(Throwable error);
}`;

export interface RouterRule {
  task: string;
  primaryFactors: string;
  defaultStrategy: string;
  fallbackBehavior: string;
  quotaGuard: string;
}

export const SMART_ROUTER_MATRIX: RouterRule[] = [
  {
    task: 'Coding',
    primaryFactors: 'Context window, instruction fidelity, streaming support',
    defaultStrategy: 'Select 2–3 active models tagged "coding" with lowest recent error rate',
    fallbackBehavior: 'Swap unavailable model for next eligible active coding adapter',
    quotaGuard: 'Block call if user daily ceiling would be exceeded',
  },
  {
    task: 'Education',
    primaryFactors: 'Structured clarity, step-by-step reasoning capability',
    defaultStrategy: 'Balance one fast model with one high-context reasoning model',
    fallbackBehavior: 'Return partial responses and flag unavailable provider clearly',
    quotaGuard: 'Cap debate rebuttal round to 1 pass max',
  },
  {
    task: 'Writing',
    primaryFactors: 'Output length limit, latency, tone neutrality',
    defaultStrategy: 'Fan out in parallel to user-enabled providers supporting writing',
    fallbackBehavior: 'Retry transient 429/503 once with backoff; otherwise skip',
    quotaGuard: 'Warn before invoking large-context output templates',
  },
  {
    task: 'Summarization',
    primaryFactors: 'Context window capacity, low estimated cost/1M tokens',
    defaultStrategy: 'Route first to fast, cost-efficient eligible providers',
    fallbackBehavior: 'Chunk oversized input sequentially if context limit reached',
    quotaGuard: 'Enforce pre-flight token estimate check',
  },
  {
    task: 'Reasoning',
    primaryFactors: 'Long-form reasoning tag, independent judge eligibility',
    defaultStrategy: 'Pair distinct model families to reduce correlated blind spots',
    fallbackBehavior: 'Require minimum 2 responses before running Disagreement Detector',
    quotaGuard: 'Separately meter judge model token consumption',
  },
  {
    task: 'Document Analysis',
    primaryFactors: 'Context capacity, citation preservation, chunk packing',
    defaultStrategy: 'Retrieve top-N relevant document_chunks and pass page references',
    fallbackBehavior: 'Surface extraction failure explicitly without fabricating text',
    quotaGuard: 'Reject files over configured MB cap prior to Tika parsing',
  },
];

export interface SecurityControl {
  area: string;
  control: string;
  mitigation: string;
}

export const SECURITY_CONTROLS: SecurityControl[] = [
  {
    area: 'Authentication',
    control: 'BCrypt (cost 12) + Short-Lived JWT + Refresh Cookie Rotation',
    mitigation: 'Prevents credential leaks, replay attacks, and XSS token theft',
  },
  {
    area: 'Provider Keys (BYOK)',
    control: 'AES-256-GCM Encryption with Random IV & Env Master Key',
    mitigation: 'API keys never appear in plaintext in MySQL, logs, or frontend JSON',
  },
  {
    area: 'Authorization',
    control: 'Service-layer Ownership Verification (user_id == auth.userId)',
    mitigation: 'Blocks IDOR access across conversations, documents, and usage logs',
  },
  {
    area: 'Input & File Safety',
    control: 'Bean Validation + Apache Tika Magic-Byte MIME Verification',
    mitigation: 'Stops disguised executables, oversized uploads, and path traversal',
  },
  {
    area: 'Database Safety',
    control: 'Parameterized Spring Data JPA / JPQL Queries + Flyway',
    mitigation: 'Eliminates SQL injection vectors and uncontrolled schema drift',
  },
  {
    area: 'Abuse & Errors',
    control: 'Bucket4j Rate Limiting + RFC 7807 Sanitized Error Payloads',
    mitigation: 'Prevents quota exhaustion and suppresses internal stack traces',
  },
];

export interface ApiEndpointGroup {
  domain: string;
  endpoints: { method: string; path: string; summary: string }[];
}

export const API_ENDPOINTS: ApiEndpointGroup[] = [
  {
    domain: 'Authentication',
    endpoints: [
      { method: 'POST', path: '/api/v1/auth/register', summary: 'Create account & default FREE subscription' },
      { method: 'POST', path: '/api/v1/auth/login', summary: 'Issue short-lived access JWT & refresh cookie' },
      { method: 'POST', path: '/api/v1/auth/refresh', summary: 'Rotate refresh cookie and renew access JWT' },
      { method: 'POST', path: '/api/v1/auth/forgot-password', summary: 'Send hashed single-use recovery token' },
    ],
  },
  {
    domain: 'AI Arena, Judge & Debate',
    endpoints: [
      { method: 'POST', path: '/api/v1/arena/ask', summary: 'Parallel multi-model execution with partial failure handling' },
      { method: 'POST', path: '/api/v1/evaluations/judge', summary: 'Run independent AI Judge synthesis & contradiction check' },
      { method: 'POST', path: '/api/v1/debate/run', summary: 'Execute initial round, bounded rebuttal, and final assessment' },
    ],
  },
  {
    domain: 'Documents & Conversations',
    endpoints: [
      { method: 'POST', path: '/api/v1/documents/upload', summary: 'Validate & extract PDF/TXT/DOCX via Apache Tika' },
      { method: 'POST', path: '/api/v1/documents/{id}/ask', summary: 'Multi-model Q&A grounded in document_chunks' },
      { method: 'GET', path: '/api/v1/conversations', summary: 'Paginated search, filter, and organize saved threads' },
    ],
  },
  {
    domain: 'Providers & Usage',
    endpoints: [
      { method: 'PUT', path: '/api/v1/settings/providers/{key}', summary: 'Store encrypted BYOK key & per-provider daily cap' },
      { method: 'GET', path: '/api/v1/usage/summary', summary: 'Daily requests, token counts, cost estimates & errors' },
      { method: 'GET', path: '/actuator/health', summary: 'Container liveness & readiness probe' },
    ],
  },
];

export const DEPLOYMENT_TIERS = [
  {
    layer: 'Frontend',
    target: 'Vercel (Static Vite Build)',
    notes: 'Free hobby tier suitable for initial launch; verify commercial terms before scaling.',
  },
  {
    layer: 'Backend API',
    target: 'Render Web Service (Docker / Java 21)',
    notes: 'Free tier sleeps when idle and is subject to provider limits; configure HikariCP maxPoolSize=5.',
  },
  {
    layer: 'Database',
    target: 'Managed MySQL 8 (TLS Required)',
    notes: 'Never store MySQL inside ephemeral container disk. Use managed MySQL with automated backups.',
  },
  {
    layer: 'AI Providers',
    target: 'Gemini API · Groq API · Ollama (Local)',
    notes: 'Eligible free tiers carry strict RPM/TPD caps. Never advertise third-party free APIs as unlimited.',
  },
];
