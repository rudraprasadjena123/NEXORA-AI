export interface FileNode {
  name: string;
  path: string;
  type: 'dir' | 'file';
  description: string;
  children?: FileNode[];
}

export const FOLDER_TREE: FileNode[] = [
  {
    name: 'nexora-backend',
    path: 'nexora-backend/',
    type: 'dir',
    description: 'Java 21 · Spring Boot 3.x · Maven · Layered clean architecture',
    children: [
      {
        name: 'pom.xml',
        path: 'nexora-backend/pom.xml',
        type: 'file',
        description: 'Spring Web, Data JPA, Security, Validation, Flyway, MySQL Connector, Apache Tika, SpringDoc OpenAPI, Bucket4j, JUnit 5, Mockito.',
      },
      {
        name: 'Dockerfile',
        path: 'nexora-backend/Dockerfile',
        type: 'file',
        description: 'Multi-stage Eclipse Temurin 21 JRE build with non-root user and healthcheck.',
      },
      {
        name: 'src/main/java/ai/nexora',
        path: 'nexora-backend/src/main/java/ai/nexora/',
        type: 'dir',
        description: 'Application root package following strict separation of concerns.',
        children: [
          {
            name: 'controller/',
            path: 'nexora-backend/src/main/java/ai/nexora/controller/',
            type: 'dir',
            description: 'Thin REST controllers: AuthController, ArenaController, EvaluationController, DebateController, DocumentController, ConversationController, ProviderSettingsController, UsageController.',
          },
          {
            name: 'service/',
            path: 'nexora-backend/src/main/java/ai/nexora/service/',
            type: 'dir',
            description: 'Business logic & @Transactional orchestration: AuthService, ArenaService, EvaluationService, DebateService, DocumentService, ConversationService, UsageService.',
          },
          {
            name: 'repository/',
            path: 'nexora-backend/src/main/java/ai/nexora/repository/',
            type: 'dir',
            description: 'Spring Data JPA repositories for all 17 entities with ownership-scoped queries and pagination.',
          },
          {
            name: 'entity/',
            path: 'nexora-backend/src/main/java/ai/nexora/entity/',
            type: 'dir',
            description: 'JPA entities mapped strictly to Flyway MySQL 8 tables (never exposed directly in HTTP responses).',
          },
          {
            name: 'dto/',
            path: 'nexora-backend/src/main/java/ai/nexora/dto/',
            type: 'dir',
            description: 'Validated Java record request/response DTOs and standardized ApiResponse envelope.',
          },
          {
            name: 'mapper/',
            path: 'nexora-backend/src/main/java/ai/nexora/mapper/',
            type: 'dir',
            description: 'Explicit entity <-> DTO mappers (MapStruct or deterministic static mappers).',
          },
          {
            name: 'ai/',
            path: 'nexora-backend/src/main/java/ai/nexora/ai/',
            type: 'dir',
            description: 'Modular multi-provider engine decoupled from HTTP controllers.',
            children: [
              {
                name: 'provider/',
                path: 'nexora-backend/src/main/java/ai/nexora/ai/provider/',
                type: 'dir',
                description: 'AIProvider interface + GeminiProvider, GroqProvider, OllamaProvider, plus future OpenAIProvider & AnthropicProvider adapter stubs.',
              },
              {
                name: 'router/',
                path: 'nexora-backend/src/main/java/ai/nexora/ai/router/',
                type: 'dir',
                description: 'ModelRouter, SmartTaskSelector, ResilienceRetryPolicy, ProviderHealthRegistry, RequestDeduplicator.',
              },
              {
                name: 'judge/',
                path: 'nexora-backend/src/main/java/ai/nexora/ai/judge/',
                type: 'dir',
                description: 'AiJudgeEngine, DisagreementDetector, RubricPromptBuilder, UncertaintyFormatter.',
              },
              {
                name: 'debate/',
                path: 'nexora-backend/src/main/java/ai/nexora/ai/debate/',
                type: 'dir',
                description: 'DebateOrchestrator enforcing max 1 rebuttal round and hard token ceilings.',
              },
              {
                name: 'document/',
                path: 'nexora-backend/src/main/java/ai/nexora/ai/document/',
                type: 'dir',
                description: 'TikaTextExtractor, MimeMagicValidator, TokenAwareChunker.',
              },
            ],
          },
          {
            name: 'security/',
            path: 'nexora-backend/src/main/java/ai/nexora/security/',
            type: 'dir',
            description: 'JwtTokenProvider, JwtAuthenticationFilter, EncryptionService (AES-256-GCM), RateLimitFilter (Bucket4j).',
          },
          {
            name: 'config/',
            path: 'nexora-backend/src/main/java/ai/nexora/config/',
            type: 'dir',
            description: 'SecurityConfig, CorsConfig, OpenApiConfig, AsyncExecutorConfig, WebClientConfig.',
          },
          {
            name: 'exception/',
            path: 'nexora-backend/src/main/java/ai/nexora/exception/',
            type: 'dir',
            description: 'GlobalExceptionHandler (RFC 7807 ProblemDetail), QuotaExceededException, ProviderUnavailableException.',
          },
          {
            name: 'util/',
            path: 'nexora-backend/src/main/java/ai/nexora/util/',
            type: 'dir',
            description: 'HashUtil (SHA-256), FilenameSanitizer, CostEstimator, DateTimeUtils.',
          },
        ],
      },
      {
        name: 'src/main/resources/db/migration',
        path: 'nexora-backend/src/main/resources/db/migration/',
        type: 'dir',
        description: 'Versioned Flyway SQL migrations: V1__init_schema.sql, V2__seed_roles_and_providers.sql.',
      },
      {
        name: 'src/test/java/ai/nexora',
        path: 'nexora-backend/src/test/java/ai/nexora/',
        type: 'dir',
        description: 'JUnit 5 unit tests, Mockito router/judge tests, provider failure simulation, @DataJpaTest repositories, MockMvc auth tests.',
      },
    ],
  },
  {
    name: 'nexora-frontend',
    path: 'nexora-frontend/',
    type: 'dir',
    description: 'React 19 · Vite · TypeScript · Tailwind CSS · shadcn/ui · TanStack Query',
    children: [
      {
        name: 'src/pages/',
        path: 'nexora-frontend/src/pages/',
        type: 'dir',
        description: '10 complete SaaS screens: Landing, Login/Register/Reset, Dashboard, Arena, Comparison, Documents, History, Providers, Usage, Profile.',
      },
      {
        name: 'src/components/ui/',
        path: 'nexora-frontend/src/components/ui/',
        type: 'dir',
        description: 'Accessible shadcn/ui primitives (Button, Dialog, Drawer, Input, Tabs, Table, Skeleton, Tooltip).',
      },
      {
        name: 'src/components/layout/',
        path: 'nexora-frontend/src/components/layout/',
        type: 'dir',
        description: 'AppShell, ResponsiveSidebar, MobileNavDrawer, TopBar, ThemeToggle.',
      },
      {
        name: 'src/features/',
        path: 'nexora-frontend/src/features/',
        type: 'dir',
        description: 'Domain feature modules: arena/, judge/, debate/, documents/, conversations/, providers/, usage/.',
      },
      {
        name: 'src/services/',
        path: 'nexora-frontend/src/services/',
        type: 'dir',
        description: 'Axios instance with JWT refresh interceptor + typed API client functions per domain.',
      },
      {
        name: 'src/hooks/',
        path: 'nexora-frontend/src/hooks/',
        type: 'dir',
        description: 'TanStack Query hooks, useAuth, useTheme, useSSEStream.',
      },
      {
        name: 'src/types/',
        path: 'nexora-frontend/src/types/',
        type: 'dir',
        description: 'Strict TypeScript interfaces mirroring backend Java DTO records.',
      },
    ],
  },
  {
    name: 'docker-compose.yml',
    path: 'docker-compose.yml',
    type: 'file',
    description: 'Local development stack: MySQL 8.0, Spring Boot backend, optional Ollama container.',
  },
  {
    name: '.env.example',
    path: '.env.example',
    type: 'file',
    description: 'Placeholder environment variable template (JWT secret, AES master key, DB URL, Gemini/Groq/Ollama config).',
  },
  {
    name: '.github/workflows/ci.yml',
    path: '.github/workflows/ci.yml',
    type: 'file',
    description: 'Automated CI running mvn test, npm run lint, and npm run build on pull requests.',
  },
  {
    name: 'README.md',
    path: 'README.md',
    type: 'file',
    description: 'Setup guide, ER documentation, API key configuration, testing, and free-first deployment checklist.',
  },
];

export interface PageSpec {
  id: string;
  name: string;
  route: string;
  purpose: string;
  keyElements: string[];
  mobileBehavior: string;
}

export const SAAS_PAGE_SPECS: PageSpec[] = [
  {
    id: '01',
    name: 'Landing Page',
    route: '/',
    purpose: 'Clear commercial entry showcasing multi-model comparison without hype.',
    keyElements: ['Hero with tagline', 'Side-by-side preview', 'Supported providers', 'How it works', 'Transparent pricing', 'FAQ'],
    mobileBehavior: 'Single-column stacked hero and touch-friendly accordion FAQ.',
  },
  {
    id: '02',
    name: 'Authentication',
    route: '/login · /register · /forgot-password',
    purpose: 'Account creation, sign-in, and token-based password recovery.',
    keyElements: ['Email/password validation', 'BCrypt server auth', 'Password visibility toggle', 'Recovery confirmation state'],
    mobileBehavior: 'Centered full-width form with 44px minimum input and button height.',
  },
  {
    id: '03',
    name: 'Main Dashboard',
    route: '/app',
    purpose: 'Command center summarizing activity, recent sessions, and provider status.',
    keyElements: ['Welcome & quick actions', 'Recent conversations', 'Daily quota summary', 'Provider health list'],
    mobileBehavior: '2-column summary grid collapsing to 1 column on narrow Android widths.',
  },
  {
    id: '04',
    name: 'AI Arena Workspace',
    route: '/app/arena',
    purpose: 'Core workspace to send one prompt to multiple AI models simultaneously.',
    keyElements: ['Prompt composer', 'Multi-model picker', 'Side-by-side cards', 'Latency & token readout', 'Copy / regenerate / save'],
    mobileBehavior: 'Swipeable segmented model tabs instead of cramped narrow columns.',
  },
  {
    id: '05',
    name: 'AI Comparison & Judge',
    route: '/app/compare/:id',
    purpose: 'Deep inspection of conflicts, unsupported claims, and consolidated synthesis.',
    keyElements: ['Disagreement matrix', 'Uncertainty notes', 'Consolidated answer', 'Evidence indicators'],
    mobileBehavior: 'Accordion cards separating each model stance and conflict note.',
  },
  {
    id: '06',
    name: 'Document Intelligence',
    route: '/app/documents',
    purpose: 'Upload PDF, TXT, or DOCX files and query them across multiple models.',
    keyElements: ['Drag-and-drop uploader', 'Type/size validation', 'Extracted preview', 'Multi-model Q&A panel'],
    mobileBehavior: 'Tap-to-select file picker and stacked preview/question tabs.',
  },
  {
    id: '07',
    name: 'Conversation History',
    route: '/app/history',
    purpose: 'Search, rename, pin, organize, export, and delete saved threads.',
    keyElements: ['Instant search input', 'Mode filters', 'Favorite answers', 'Markdown/JSON export'],
    mobileBehavior: 'Compact list rows with overflow action menu.',
  },
  {
    id: '08',
    name: 'Provider Settings',
    route: '/app/settings/providers',
    purpose: 'Configure encrypted BYOK keys, daily limits, and Ollama local endpoint.',
    keyElements: ['Masked last-4 key indicator', 'Enable/disable toggle', 'Daily request cap', 'Live availability check'],
    mobileBehavior: 'Stacked provider configuration sheets.',
  },
  {
    id: '09',
    name: 'Usage Analytics',
    route: '/app/usage',
    purpose: 'Transparent tracking of requests, token totals, estimated spend, and errors.',
    keyElements: ['Recharts request/cost graphs', 'Model breakdown table', 'Daily quota progress', 'Sanitized error log'],
    mobileBehavior: 'Scrollable horizontal data table and responsive chart aspect ratios.',
  },
  {
    id: '10',
    name: 'User Profile',
    route: '/app/settings/profile',
    purpose: 'Account preferences, theme selection, password change, and deletion.',
    keyElements: ['Profile form', 'Light/Dark/System theme', 'Active plan summary', 'Account deletion confirmation'],
    mobileBehavior: 'Clean single-column settings stack.',
  },
];

export interface PhasePlan {
  phase: string;
  title: string;
  status: 'Completed' | 'Current Phase' | 'Awaiting Approval' | 'Planned';
  deliverables: string[];
  testCases: string[];
  commonErrors: string[];
}

export const DEVELOPMENT_PHASES: PhasePlan[] = [
  {
    phase: 'Phase 1',
    title: 'Architecture, ER Schema, Folder Structure & UI System',
    status: 'Completed',
    deliverables: [
      'Layered Spring Boot 3 + React architecture and AIProvider adapter contract',
      'Normalized 17-table MySQL 8 ER diagram with PK/FK/indexes and Flyway DDL',
      'Complete mono-repo folder structure across backend, frontend, and CI/DevOps',
      'Light/Dark SaaS design system tokens and 10-page responsive UX specification',
    ],
    testCases: [
      'Verify every required entity (1–17) maps cleanly with FK integrity and cascade rules',
      'Confirm zero plaintext passwords or unencrypted API keys in schema design',
      'Confirm every major feature maps to an owning backend service and UI route',
    ],
    commonErrors: [
      'Skipping composite indexes on (user_id, created_at) causing slow history/usage queries',
      'Exposing JPA entities directly instead of DTO records',
    ],
  },
  {
    phase: 'Phase 2',
    title: 'MySQL Schema, Spring Boot Core, Entities & Auth',
    status: 'Completed',
    deliverables: [
      'Flyway V1__init_schema.sql and V2__seed_roles_and_providers.sql',
      'Spring Boot 3 project scaffold, JPA entities, repositories, and DTOs',
      'BCrypt + JWT + Refresh cookie + Password recovery + AES-256-GCM encryption utility',
      'Global RFC 7807 exception handling and Swagger/OpenAPI docs',
    ],
    testCases: [
      'Register/login/refresh/logout round-trip integration tests',
      'Unauthorized (401) and cross-user ownership denial (403) tests',
    ],
    commonErrors: [
      'Flyway checksum mismatch after editing an already-applied migration',
      'CORS credential failure when SameSite/Origin headers mismatch',
    ],
  },
  {
    phase: 'Phase 3',
    title: 'React Frontend, Landing Page, Dashboard & Shell',
    status: 'Completed',
    deliverables: [
      'Landing page, Auth flows, AppShell sidebar, mobile navigation drawer',
      'Main Dashboard, Theme toggle (Light/Dark), Axios JWT refresh interceptor',
      'TanStack Query state setup and reusable shadcn/ui component library',
    ],
    testCases: [
      'Responsive rendering checks at 1440px, 768px, 390px, and 360px',
      'Protected route redirect when unauthenticated',
    ],
    commonErrors: [
      'Tailwind v4 dark mode mismatch if @custom-variant dark is missing',
      'Horizontal overflow on side-by-side comparison grids on mobile',
    ],
  },
  {
    phase: 'Phase 4',
    title: 'Gemini, Groq, Ollama Adapters & ModelRouter',
    status: 'Completed',
    deliverables: [
      'GeminiProvider, GroqProvider, OllamaProvider + OpenAI/Anthropic adapter stubs',
      'ModelRouter with parallel fan-out, timeouts, transient retry, and partial results',
      'Smart task routing config and AI Arena streaming workspace',
    ],
    testCases: [
      'Simulate one provider timeout while second succeeds (partial result preserved)',
      'Verify daily quota blocks call before external API dispatch',
    ],
    commonErrors: [
      'Retrying HTTP 400/401 client errors instead of transient 429/503 only',
      'Leaking raw upstream provider payloads containing sensitive headers',
    ],
  },
  {
    phase: 'Phase 5',
    title: 'Comparison Engine, AI Judge, Disagreements & Debate',
    status: 'Completed',
    deliverables: [
      'Structured rubric comparison without claiming scores prove factual truth',
      'Independent judge model synthesis preserving disagreements and uncertainty',
      'Bounded 1-round Debate Mode with cost/token ceiling enforcement',
    ],
    testCases: [
      'Malformed judge JSON fallback parsing test',
      'Debate mode stops strictly after configured rebuttal limit',
    ],
    commonErrors: [
      'Using the exact same model as generator and sole judge without transparency',
      'Allowing unbounded multi-round debate loops that burn API quota',
    ],
  },
  {
    phase: 'Phase 6',
    title: 'Document Intelligence, History & Usage Analytics',
    status: 'Completed',
    deliverables: [
      'Apache Tika PDF/TXT/DOCX upload pipeline with magic-byte validation & chunking',
      'Conversation search, rename, pin, delete, favorite answers, Markdown/JSON export',
      'Usage analytics dashboards (Recharts) for tokens, latency, errors, and cost estimates',
    ],
    testCases: [
      'Reject spoofed file extension (renamed executable with .pdf suffix)',
      'Verify user cannot query or delete another user’s uploaded document',
    ],
    commonErrors: [
      'Loading entire large PDF into a single prompt instead of token-bounded chunks',
      'Trusting Content-Type header alone without server-side magic-byte check',
    ],
  },
  {
    phase: 'Phase 7',
    title: 'Testing Suite, Security Audit & Performance Tuning',
    status: 'Completed',
    deliverables: [
      'JUnit 5 + Mockito + MockMvc + @DataJpaTest + React component tests',
      'OWASP check (XSS, SQLi, IDOR, CSRF, rate limits, secret scanning)',
      'Query EXPLAIN checks, HikariCP pool tuning, bundle size optimization',
    ],
    testCases: [
      'Automated CI build and full unit/integration test suite green',
      'Load check confirming rate limiter returns HTTP 429 cleanly',
    ],
    commonErrors: [
      'N+1 JPA lazy-loading queries on conversation history lists',
    ],
  },
  {
    phase: 'Phase 8',
    title: 'GitHub CI/CD, Free-First Deployment & Verification',
    status: 'Completed',
    deliverables: [
      'GitHub Actions workflow, production Docker build, .env.example & README',
      'Vercel frontend + Render/container backend + managed MySQL 8 TLS setup',
      'Smoke tests, /actuator/health verification, and deployment troubleshooting guide',
    ],
    testCases: [
      'Live login, Arena parallel query, document upload, and restart persistence check',
    ],
    commonErrors: [
      'Missing production HTTPS/TLS parameter on managed MySQL JDBC URL',
      'Cold-start timeouts exceeding frontend Axios timeout threshold',
    ],
  },
];
