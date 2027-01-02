export type SchemaDomain =
  | 'Identity & Access'
  | 'Providers & Models'
  | 'Conversations & Arena'
  | 'Evaluation & Debate'
  | 'Documents & Templates'
  | 'Usage & Governance';

export interface ColumnDef {
  name: string;
  type: string;
  nullable: boolean;
  key?: 'PK' | 'FK' | 'UK' | 'PK/FK';
  defaultValue?: string;
  notes: string;
}

export interface IndexDef {
  name: string;
  columns: string[];
  unique?: boolean;
  purpose: string;
}

export interface ForeignKeyDef {
  column: string;
  refTable: string;
  refColumn: string;
  onDelete: 'CASCADE' | 'SET NULL' | 'RESTRICT';
}

export interface TableDef {
  id: string;
  name: string;
  domain: SchemaDomain;
  summary: string;
  engine: 'InnoDB';
  columns: ColumnDef[];
  indexes: IndexDef[];
  foreignKeys: ForeignKeyDef[];
  /** Grid coordinates in the interactive SVG ER diagram (0-1200 x 0-760 viewBox) */
  x: number;
  y: number;
  w: number;
  h: number;
}

export const SCHEMA_DOMAINS: SchemaDomain[] = [
  'Identity & Access',
  'Providers & Models',
  'Conversations & Arena',
  'Evaluation & Debate',
  'Documents & Templates',
  'Usage & Governance',
];

export const TABLES: TableDef[] = [
  {
    id: 'users',
    name: 'users',
    domain: 'Identity & Access',
    summary: 'Core user account records with BCrypt password hashes, theme preferences, and password reset token hashes.',
    engine: 'InnoDB',
    x: 40, y: 40, w: 190, h: 72,
    columns: [
      { name: 'id', type: 'CHAR(36)', nullable: false, key: 'PK', notes: 'UUID primary key' },
      { name: 'email', type: 'VARCHAR(255)', nullable: false, key: 'UK', notes: 'Normalized lowercase email' },
      { name: 'full_name', type: 'VARCHAR(120)', nullable: false, notes: 'Display name' },
      { name: 'password_hash', type: 'VARCHAR(100)', nullable: false, notes: 'BCrypt hash (cost 12); never plaintext' },
      { name: 'email_verified', type: 'BOOLEAN', nullable: false, defaultValue: 'FALSE', notes: 'Verification flag' },
      { name: 'account_status', type: "ENUM('ACTIVE','LOCKED','DELETED')", nullable: false, defaultValue: "'ACTIVE'", notes: 'Account lifecycle state' },
      { name: 'preferred_theme', type: "ENUM('LIGHT','DARK','SYSTEM')", nullable: false, defaultValue: "'SYSTEM'", notes: 'Persisted UI theme' },
      { name: 'reset_token_hash', type: 'CHAR(64)', nullable: true, notes: 'SHA-256 hash of recovery token' },
      { name: 'reset_expires_at', type: 'TIMESTAMP', nullable: true, notes: 'Token expiration window' },
      { name: 'created_at', type: 'TIMESTAMP', nullable: false, defaultValue: 'CURRENT_TIMESTAMP', notes: 'Created timestamp' },
      { name: 'updated_at', type: 'TIMESTAMP', nullable: false, defaultValue: 'CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP', notes: 'Updated timestamp' },
    ],
    indexes: [
      { name: 'uk_users_email', columns: ['email'], unique: true, purpose: 'Unique login identifier & fast lookup' },
      { name: 'idx_users_status', columns: ['account_status'], purpose: 'Filter active accounts during auth' },
    ],
    foreignKeys: [],
  },
  {
    id: 'roles',
    name: 'roles',
    domain: 'Identity & Access',
    summary: 'System role catalog (ROLE_USER, ROLE_ADMIN, ROLE_ANALYST) for Spring Security RBAC.',
    engine: 'InnoDB',
    x: 40, y: 150, w: 190, h: 66,
    columns: [
      { name: 'id', type: 'TINYINT UNSIGNED', nullable: false, key: 'PK', notes: 'Auto-increment role ID' },
      { name: 'name', type: 'VARCHAR(50)', nullable: false, key: 'UK', notes: 'e.g. ROLE_USER, ROLE_ADMIN' },
      { name: 'description', type: 'VARCHAR(255)', nullable: true, notes: 'Human-readable permission summary' },
      { name: 'created_at', type: 'TIMESTAMP', nullable: false, defaultValue: 'CURRENT_TIMESTAMP', notes: 'Created timestamp' },
    ],
    indexes: [
      { name: 'uk_roles_name', columns: ['name'], unique: true, purpose: 'Prevent duplicate role names' },
    ],
    foreignKeys: [],
  },
  {
    id: 'user_roles',
    name: 'user_roles',
    domain: 'Identity & Access',
    summary: 'Many-to-many join table assigning RBAC roles to users.',
    engine: 'InnoDB',
    x: 270, y: 100, w: 170, h: 66,
    columns: [
      { name: 'user_id', type: 'CHAR(36)', nullable: false, key: 'PK/FK', notes: 'FK -> users.id' },
      { name: 'role_id', type: 'TINYINT UNSIGNED', nullable: false, key: 'PK/FK', notes: 'FK -> roles.id' },
      { name: 'assigned_at', type: 'TIMESTAMP', nullable: false, defaultValue: 'CURRENT_TIMESTAMP', notes: 'Audit assignment timestamp' },
    ],
    indexes: [
      { name: 'idx_user_roles_role', columns: ['role_id'], purpose: 'Lookup members by role' },
    ],
    foreignKeys: [
      { column: 'user_id', refTable: 'users', refColumn: 'id', onDelete: 'CASCADE' },
      { column: 'role_id', refTable: 'roles', refColumn: 'id', onDelete: 'RESTRICT' },
    ],
  },
  {
    id: 'subscriptions',
    name: 'subscriptions',
    domain: 'Usage & Governance',
    summary: 'Plan entitlements, daily request ceilings, and token budgets enforced by the ModelRouter.',
    engine: 'InnoDB',
    x: 40, y: 265, w: 190, h: 72,
    columns: [
      { name: 'id', type: 'CHAR(36)', nullable: false, key: 'PK', notes: 'UUID primary key' },
      { name: 'user_id', type: 'CHAR(36)', nullable: false, key: 'UK', notes: 'FK -> users.id (1 active plan)' },
      { name: 'plan_tier', type: "ENUM('FREE','PRO')", nullable: false, defaultValue: "'FREE'", notes: 'Current quota tier (Free ₹0 / Pro ₹20 INR)' },
      { name: 'status', type: "ENUM('ACTIVE','PAST_DUE','CANCELLED')", nullable: false, defaultValue: "'ACTIVE'", notes: 'Billing state' },
      { name: 'daily_request_limit', type: 'INT UNSIGNED', nullable: false, defaultValue: '20', notes: 'Hard daily call ceiling (20 Free / 500 Pro)' },
      { name: 'monthly_token_budget', type: 'BIGINT UNSIGNED', nullable: false, defaultValue: '500000', notes: 'Combined token budget' },
      { name: 'period_start', type: 'TIMESTAMP', nullable: false, notes: 'Billing cycle start' },
      { name: 'period_end', type: 'TIMESTAMP', nullable: false, notes: 'Billing cycle end' },
      { name: 'created_at', type: 'TIMESTAMP', nullable: false, defaultValue: 'CURRENT_TIMESTAMP', notes: 'Created timestamp' },
      { name: 'updated_at', type: 'TIMESTAMP', nullable: false, defaultValue: 'CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP', notes: 'Updated timestamp' },
    ],
    indexes: [
      { name: 'uk_subscriptions_user', columns: ['user_id'], unique: true, purpose: 'Ensure one active record per user' },
    ],
    foreignKeys: [
      { column: 'user_id', refTable: 'users', refColumn: 'id', onDelete: 'CASCADE' },
    ],
  },
  {
    id: 'ai_providers',
    name: 'ai_providers',
    domain: 'Providers & Models',
    summary: 'Catalog of supported official AI providers (Gemini, Groq, Ollama, future OpenAI & Anthropic adapters).',
    engine: 'InnoDB',
    x: 40, y: 405, w: 190, h: 72,
    columns: [
      { name: 'id', type: 'CHAR(36)', nullable: false, key: 'PK', notes: 'UUID primary key' },
      { name: 'provider_key', type: 'VARCHAR(40)', nullable: false, key: 'UK', notes: 'gemini, groq, ollama, openai, anthropic' },
      { name: 'display_name', type: 'VARCHAR(80)', nullable: false, notes: 'UI display label' },
      { name: 'api_base_url', type: 'VARCHAR(255)', nullable: true, notes: 'Official endpoint base URL' },
      { name: 'supports_streaming', type: 'BOOLEAN', nullable: false, defaultValue: 'TRUE', notes: 'SSE capability flag' },
      { name: 'health_status', type: "ENUM('HEALTHY','DEGRADED','UNAVAILABLE','UNCONFIGURED')", nullable: false, defaultValue: "'UNCONFIGURED'", notes: 'Updated by health probe' },
      { name: 'is_enabled', type: 'BOOLEAN', nullable: false, defaultValue: 'TRUE', notes: 'Global admin switch' },
      { name: 'created_at', type: 'TIMESTAMP', nullable: false, defaultValue: 'CURRENT_TIMESTAMP', notes: 'Created timestamp' },
      { name: 'updated_at', type: 'TIMESTAMP', nullable: false, defaultValue: 'CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP', notes: 'Updated timestamp' },
    ],
    indexes: [
      { name: 'uk_providers_key', columns: ['provider_key'], unique: true, purpose: 'Fast adapter lookup by key' },
    ],
    foreignKeys: [],
  },
  {
    id: 'ai_models',
    name: 'ai_models',
    domain: 'Providers & Models',
    summary: 'Individual models per provider with context window, capability flags, and configurable cost estimates.',
    engine: 'InnoDB',
    x: 270, y: 405, w: 185, h: 72,
    columns: [
      { name: 'id', type: 'CHAR(36)', nullable: false, key: 'PK', notes: 'UUID primary key' },
      { name: 'provider_id', type: 'CHAR(36)', nullable: false, key: 'FK', notes: 'FK -> ai_providers.id' },
      { name: 'model_code', type: 'VARCHAR(100)', nullable: false, notes: 'Official API model ID' },
      { name: 'display_name', type: 'VARCHAR(120)', nullable: false, notes: 'Human-readable model name' },
      { name: 'context_window', type: 'INT UNSIGNED', nullable: false, defaultValue: '32768', notes: 'Max context tokens' },
      { name: 'capability_tags', type: 'JSON', nullable: false, notes: 'e.g. ["coding","reasoning","summarization"]' },
      { name: 'input_cost_per_1m', type: 'DECIMAL(10,4)', nullable: true, notes: 'Estimated USD/1M input tokens' },
      { name: 'output_cost_per_1m', type: 'DECIMAL(10,4)', nullable: true, notes: 'Estimated USD/1M output tokens' },
      { name: 'is_judge_eligible', type: 'BOOLEAN', nullable: false, defaultValue: 'FALSE', notes: 'Allowed as AI Judge selector' },
      { name: 'is_active', type: 'BOOLEAN', nullable: false, defaultValue: 'TRUE', notes: 'Visible in Arena selector' },
      { name: 'created_at', type: 'TIMESTAMP', nullable: false, defaultValue: 'CURRENT_TIMESTAMP', notes: 'Created timestamp' },
    ],
    indexes: [
      { name: 'uk_provider_model', columns: ['provider_id', 'model_code'], unique: true, purpose: 'Prevent duplicate model codes per provider' },
      { name: 'idx_models_active', columns: ['is_active', 'is_judge_eligible'], purpose: 'Filter selectable & judge models' },
    ],
    foreignKeys: [
      { column: 'provider_id', refTable: 'ai_providers', refColumn: 'id', onDelete: 'CASCADE' },
    ],
  },
  {
    id: 'user_provider_settings',
    name: 'user_provider_settings',
    domain: 'Providers & Models',
    summary: 'Per-user encrypted BYOK credentials (AES-256-GCM ciphertext + IV + key version) and daily provider caps.',
    engine: 'InnoDB',
    x: 270, y: 265, w: 185, h: 72,
    columns: [
      { name: 'id', type: 'CHAR(36)', nullable: false, key: 'PK', notes: 'UUID primary key' },
      { name: 'user_id', type: 'CHAR(36)', nullable: false, key: 'FK', notes: 'FK -> users.id' },
      { name: 'provider_id', type: 'CHAR(36)', nullable: false, key: 'FK', notes: 'FK -> ai_providers.id' },
      { name: 'encrypted_api_key', type: 'TEXT', nullable: true, notes: 'AES-256-GCM ciphertext; never plaintext' },
      { name: 'key_iv', type: 'VARBINARY(16)', nullable: true, notes: 'Random GCM initialization vector' },
      { name: 'key_version', type: 'SMALLINT UNSIGNED', nullable: false, defaultValue: '1', notes: 'Master key rotation version' },
      { name: 'api_key_last4', type: 'CHAR(4)', nullable: true, notes: 'Masked display suffix only' },
      { name: 'custom_base_url', type: 'VARCHAR(255)', nullable: true, notes: 'Optional local Ollama URL' },
      { name: 'daily_req_limit', type: 'INT UNSIGNED', nullable: false, defaultValue: '25', notes: 'User-configured provider cap' },
      { name: 'is_enabled', type: 'BOOLEAN', nullable: false, defaultValue: 'TRUE', notes: 'Toggle provider on/off' },
      { name: 'updated_at', type: 'TIMESTAMP', nullable: false, defaultValue: 'CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP', notes: 'Updated timestamp' },
    ],
    indexes: [
      { name: 'uk_user_provider', columns: ['user_id', 'provider_id'], unique: true, purpose: 'Single settings row per user & provider' },
    ],
    foreignKeys: [
      { column: 'user_id', refTable: 'users', refColumn: 'id', onDelete: 'CASCADE' },
      { column: 'provider_id', refTable: 'ai_providers', refColumn: 'id', onDelete: 'CASCADE' },
    ],
  },
  {
    id: 'conversations',
    name: 'conversations',
    domain: 'Conversations & Arena',
    summary: 'Saved user sessions across Arena, Comparison, Debate, and Document Q&A modes with soft-delete support.',
    engine: 'InnoDB',
    x: 500, y: 40, w: 195, h: 72,
    columns: [
      { name: 'id', type: 'CHAR(36)', nullable: false, key: 'PK', notes: 'UUID primary key' },
      { name: 'user_id', type: 'CHAR(36)', nullable: false, key: 'FK', notes: 'FK -> users.id (ownership check)' },
      { name: 'title', type: 'VARCHAR(180)', nullable: false, notes: 'Editable conversation title' },
      { name: 'mode', type: "ENUM('ARENA','COMPARISON','DEBATE','DOCUMENT_QA')", nullable: false, defaultValue: "'ARENA'", notes: 'Primary workspace mode' },
      { name: 'folder_label', type: 'VARCHAR(60)', nullable: true, notes: 'Organization group' },
      { name: 'is_pinned', type: 'BOOLEAN', nullable: false, defaultValue: 'FALSE', notes: 'Favorite / pinned flag' },
      { name: 'deleted_at', type: 'TIMESTAMP', nullable: true, notes: 'Soft delete timestamp' },
      { name: 'created_at', type: 'TIMESTAMP', nullable: false, defaultValue: 'CURRENT_TIMESTAMP', notes: 'Created timestamp' },
      { name: 'updated_at', type: 'TIMESTAMP', nullable: false, defaultValue: 'CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP', notes: 'Last activity timestamp' },
    ],
    indexes: [
      { name: 'idx_conv_user_updated', columns: ['user_id', 'updated_at'], purpose: 'Paginated history listing' },
      { name: 'idx_conv_user_title', columns: ['user_id', 'title'], purpose: 'Conversation search & filtering' },
    ],
    foreignKeys: [
      { column: 'user_id', refTable: 'users', refColumn: 'id', onDelete: 'CASCADE' },
    ],
  },
  {
    id: 'messages',
    name: 'messages',
    domain: 'Conversations & Arena',
    summary: 'Ordered conversation turns linking user prompts, task categories, and optional document context.',
    engine: 'InnoDB',
    x: 500, y: 170, w: 195, h: 72,
    columns: [
      { name: 'id', type: 'CHAR(36)', nullable: false, key: 'PK', notes: 'UUID primary key' },
      { name: 'conversation_id', type: 'CHAR(36)', nullable: false, key: 'FK', notes: 'FK -> conversations.id' },
      { name: 'sender_type', type: "ENUM('USER','SYSTEM')", nullable: false, defaultValue: "'USER'", notes: 'Turn origin' },
      { name: 'task_category', type: "ENUM('GENERAL','CODING','EDUCATION','WRITING','SUMMARIZATION','REASONING','DOCUMENT')", nullable: false, defaultValue: "'GENERAL'", notes: 'Smart Model Router category' },
      { name: 'content', type: 'MEDIUMTEXT', nullable: false, notes: 'Prompt text' },
      { name: 'document_id', type: 'CHAR(36)', nullable: true, key: 'FK', notes: 'Optional FK -> uploaded_documents.id' },
      { name: 'idempotency_key', type: 'CHAR(64)', nullable: true, key: 'UK', notes: 'Prevents duplicate parallel calls' },
      { name: 'created_at', type: 'TIMESTAMP', nullable: false, defaultValue: 'CURRENT_TIMESTAMP', notes: 'Created timestamp' },
    ],
    indexes: [
      { name: 'idx_msg_conv_created', columns: ['conversation_id', 'created_at'], purpose: 'Ordered thread rendering' },
    ],
    foreignKeys: [
      { column: 'conversation_id', refTable: 'conversations', refColumn: 'id', onDelete: 'CASCADE' },
      { column: 'document_id', refTable: 'uploaded_documents', refColumn: 'id', onDelete: 'SET NULL' },
    ],
  },
  {
    id: 'model_responses',
    name: 'model_responses',
    domain: 'Conversations & Arena',
    summary: 'Individual model outputs per prompt including latency, token usage, estimated cost, and debate round index.',
    engine: 'InnoDB',
    x: 500, y: 315, w: 195, h: 76,
    columns: [
      { name: 'id', type: 'CHAR(36)', nullable: false, key: 'PK', notes: 'UUID primary key' },
      { name: 'message_id', type: 'CHAR(36)', nullable: false, key: 'FK', notes: 'FK -> messages.id' },
      { name: 'model_id', type: 'CHAR(36)', nullable: false, key: 'FK', notes: 'FK -> ai_models.id' },
      { name: 'round_number', type: 'TINYINT UNSIGNED', nullable: false, defaultValue: '1', notes: '1 = initial, 2 = debate rebuttal' },
      { name: 'status', type: "ENUM('SUCCESS','TIMEOUT','RATE_LIMITED','ERROR')", nullable: false, notes: 'Supports partial result capture' },
      { name: 'response_text', type: 'LONGTEXT', nullable: true, notes: 'Generated markdown output' },
      { name: 'error_code', type: 'VARCHAR(60)', nullable: true, notes: 'Sanitized provider error code' },
      { name: 'latency_ms', type: 'INT UNSIGNED', nullable: true, notes: 'Measured end-to-end latency' },
      { name: 'input_tokens', type: 'INT UNSIGNED', nullable: true, notes: 'Reported prompt tokens' },
      { name: 'output_tokens', type: 'INT UNSIGNED', nullable: true, notes: 'Reported completion tokens' },
      { name: 'estimated_cost_usd', type: 'DECIMAL(12,6)', nullable: true, notes: 'Calculated cost snapshot' },
      { name: 'is_favorite', type: 'BOOLEAN', nullable: false, defaultValue: 'FALSE', notes: 'Saved favorite answer flag' },
      { name: 'created_at', type: 'TIMESTAMP', nullable: false, defaultValue: 'CURRENT_TIMESTAMP', notes: 'Created timestamp' },
    ],
    indexes: [
      { name: 'idx_resp_msg_round', columns: ['message_id', 'round_number'], purpose: 'Load side-by-side cards fast' },
      { name: 'idx_resp_model_status', columns: ['model_id', 'status'], purpose: 'Reliability & latency metrics' },
    ],
    foreignKeys: [
      { column: 'message_id', refTable: 'messages', refColumn: 'id', onDelete: 'CASCADE' },
      { column: 'model_id', refTable: 'ai_models', refColumn: 'id', onDelete: 'RESTRICT' },
    ],
  },
  {
    id: 'response_evaluations',
    name: 'response_evaluations',
    domain: 'Evaluation & Debate',
    summary: 'Independent AI Judge assessments capturing rubric dimensions, uncertainty notes, and consolidated synthesis.',
    engine: 'InnoDB',
    x: 750, y: 205, w: 205, h: 76,
    columns: [
      { name: 'id', type: 'CHAR(36)', nullable: false, key: 'PK', notes: 'UUID primary key' },
      { name: 'message_id', type: 'CHAR(36)', nullable: false, key: 'FK', notes: 'FK -> messages.id' },
      { name: 'judge_model_id', type: 'CHAR(36)', nullable: false, key: 'FK', notes: 'Separately configured judge model' },
      { name: 'evaluation_type', type: "ENUM('COMPARISON','JUDGE','DEBATE_VERDICT')", nullable: false, notes: 'Evaluation workflow type' },
      { name: 'rubric_json', type: 'JSON', nullable: false, notes: 'Relevance, completeness, clarity, consistency notes' },
      { name: 'similarities_json', type: 'JSON', nullable: true, notes: 'Shared points across responses' },
      { name: 'missing_info_json', type: 'JSON', nullable: true, notes: 'Gaps & unverified assumptions' },
      { name: 'consolidated_answer', type: 'LONGTEXT', nullable: false, notes: 'Synthesized answer preserving nuances' },
      { name: 'uncertainty_notes', type: 'TEXT', nullable: true, notes: 'Explicit caveats (not proof of truth)' },
      { name: 'created_at', type: 'TIMESTAMP', nullable: false, defaultValue: 'CURRENT_TIMESTAMP', notes: 'Created timestamp' },
    ],
    indexes: [
      { name: 'idx_eval_message', columns: ['message_id', 'evaluation_type'], purpose: 'Retrieve latest judge report' },
    ],
    foreignKeys: [
      { column: 'message_id', refTable: 'messages', refColumn: 'id', onDelete: 'CASCADE' },
      { column: 'judge_model_id', refTable: 'ai_models', refColumn: 'id', onDelete: 'RESTRICT' },
    ],
  },
  {
    id: 'disagreements',
    name: 'disagreements',
    domain: 'Evaluation & Debate',
    summary: 'Structured conflicts, contradictions, and unsupported claims extracted between competing model responses.',
    engine: 'InnoDB',
    x: 750, y: 340, w: 205, h: 72,
    columns: [
      { name: 'id', type: 'CHAR(36)', nullable: false, key: 'PK', notes: 'UUID primary key' },
      { name: 'evaluation_id', type: 'CHAR(36)', nullable: false, key: 'FK', notes: 'FK -> response_evaluations.id' },
      { name: 'topic', type: 'VARCHAR(160)', nullable: false, notes: 'Claim or point of divergence' },
      { name: 'severity', type: "ENUM('LOW','MEDIUM','HIGH')", nullable: false, notes: 'Conflict impact level' },
      { name: 'disagreement_type', type: "ENUM('CONTRADICTION','UNSUPPORTED_CLAIM','SCOPE_GAP','TONE_DIFF')", nullable: false, notes: 'Nature of difference' },
      { name: 'model_a_response_id', type: 'CHAR(36)', nullable: true, key: 'FK', notes: 'FK -> model_responses.id' },
      { name: 'model_b_response_id', type: 'CHAR(36)', nullable: true, key: 'FK', notes: 'FK -> model_responses.id' },
      { name: 'explanation', type: 'TEXT', nullable: false, notes: 'Balanced explanation of conflict' },
      { name: 'evidence_note', type: 'TEXT', nullable: true, notes: 'Citation or verification hint' },
      { name: 'created_at', type: 'TIMESTAMP', nullable: false, defaultValue: 'CURRENT_TIMESTAMP', notes: 'Created timestamp' },
    ],
    indexes: [
      { name: 'idx_disagree_eval_sev', columns: ['evaluation_id', 'severity'], purpose: 'Sort high-severity conflicts first' },
    ],
    foreignKeys: [
      { column: 'evaluation_id', refTable: 'response_evaluations', refColumn: 'id', onDelete: 'CASCADE' },
      { column: 'model_a_response_id', refTable: 'model_responses', refColumn: 'id', onDelete: 'SET NULL' },
      { column: 'model_b_response_id', refTable: 'model_responses', refColumn: 'id', onDelete: 'SET NULL' },
    ],
  },
  {
    id: 'prompt_templates',
    name: 'prompt_templates',
    domain: 'Documents & Templates',
    summary: 'Reusable user and curated system prompts categorized by routing task type.',
    engine: 'InnoDB',
    x: 750, y: 40, w: 205, h: 68,
    columns: [
      { name: 'id', type: 'CHAR(36)', nullable: false, key: 'PK', notes: 'UUID primary key' },
      { name: 'user_id', type: 'CHAR(36)', nullable: true, key: 'FK', notes: 'NULL = global curated template' },
      { name: 'title', type: 'VARCHAR(140)', nullable: false, notes: 'Template title' },
      { name: 'task_category', type: "ENUM('CODING','EDUCATION','WRITING','SUMMARIZATION','REASONING','DOCUMENT')", nullable: false, notes: 'Maps to Smart Model Router' },
      { name: 'template_body', type: 'TEXT', nullable: false, notes: 'Prompt text with {{variables}}' },
      { name: 'is_public', type: 'BOOLEAN', nullable: false, defaultValue: 'FALSE', notes: 'Visibility flag' },
      { name: 'created_at', type: 'TIMESTAMP', nullable: false, defaultValue: 'CURRENT_TIMESTAMP', notes: 'Created timestamp' },
    ],
    indexes: [
      { name: 'idx_tpl_category', columns: ['task_category', 'is_public'], purpose: 'Filter templates by task' },
    ],
    foreignKeys: [
      { column: 'user_id', refTable: 'users', refColumn: 'id', onDelete: 'CASCADE' },
    ],
  },
  {
    id: 'uploaded_documents',
    name: 'uploaded_documents',
    domain: 'Documents & Templates',
    summary: 'Validated PDF, TXT, and DOCX uploads processed via Apache Tika with SHA-256 checksums and extraction state.',
    engine: 'InnoDB',
    x: 500, y: 470, w: 195, h: 72,
    columns: [
      { name: 'id', type: 'CHAR(36)', nullable: false, key: 'PK', notes: 'UUID primary key' },
      { name: 'user_id', type: 'CHAR(36)', nullable: false, key: 'FK', notes: 'FK -> users.id (ownership check)' },
      { name: 'original_filename', type: 'VARCHAR(255)', nullable: false, notes: 'Sanitized original filename' },
      { name: 'storage_key', type: 'VARCHAR(255)', nullable: false, key: 'UK', notes: 'Random UUID object path' },
      { name: 'mime_type', type: 'VARCHAR(120)', nullable: false, notes: 'Verified via Tika magic bytes' },
      { name: 'size_bytes', type: 'BIGINT UNSIGNED', nullable: false, notes: 'Enforced upload ceiling' },
      { name: 'sha256_checksum', type: 'CHAR(64)', nullable: false, notes: 'Integrity & deduplication hash' },
      { name: 'extraction_status', type: "ENUM('PENDING','READY','FAILED')", nullable: false, defaultValue: "'PENDING'", notes: 'Async parsing state' },
      { name: 'summary_text', type: 'TEXT', nullable: true, notes: 'Optional generated summary' },
      { name: 'created_at', type: 'TIMESTAMP', nullable: false, defaultValue: 'CURRENT_TIMESTAMP', notes: 'Upload timestamp' },
    ],
    indexes: [
      { name: 'idx_doc_user_created', columns: ['user_id', 'created_at'], purpose: 'User document library query' },
      { name: 'idx_doc_user_checksum', columns: ['user_id', 'sha256_checksum'], purpose: 'Detect duplicate uploads' },
    ],
    foreignKeys: [
      { column: 'user_id', refTable: 'users', refColumn: 'id', onDelete: 'CASCADE' },
    ],
  },
  {
    id: 'document_chunks',
    name: 'document_chunks',
    domain: 'Documents & Templates',
    summary: 'Segmented document passages for token-bounded multi-model Q&A and source citation references.',
    engine: 'InnoDB',
    x: 750, y: 470, w: 205, h: 72,
    columns: [
      { name: 'id', type: 'CHAR(36)', nullable: false, key: 'PK', notes: 'UUID primary key' },
      { name: 'document_id', type: 'CHAR(36)', nullable: false, key: 'FK', notes: 'FK -> uploaded_documents.id' },
      { name: 'chunk_index', type: 'INT UNSIGNED', nullable: false, notes: 'Sequential reading order' },
      { name: 'page_number', type: 'INT UNSIGNED', nullable: true, notes: 'PDF/DOCX page citation hint' },
      { name: 'content', type: 'MEDIUMTEXT', nullable: false, notes: 'Extracted chunk text' },
      { name: 'token_estimate', type: 'INT UNSIGNED', nullable: false, notes: 'Context window packing size' },
      { name: 'created_at', type: 'TIMESTAMP', nullable: false, defaultValue: 'CURRENT_TIMESTAMP', notes: 'Created timestamp' },
    ],
    indexes: [
      { name: 'uk_doc_chunk_order', columns: ['document_id', 'chunk_index'], unique: true, purpose: 'Ordered passage retrieval' },
    ],
    foreignKeys: [
      { column: 'document_id', refTable: 'uploaded_documents', refColumn: 'id', onDelete: 'CASCADE' },
    ],
  },
  {
    id: 'usage_logs',
    name: 'usage_logs',
    domain: 'Usage & Governance',
    summary: 'Immutable append-only audit log of every provider call, token count, latency, error code, and estimated cost.',
    engine: 'InnoDB',
    x: 270, y: 550, w: 185, h: 72,
    columns: [
      { name: 'id', type: 'BIGINT UNSIGNED', nullable: false, key: 'PK', notes: 'Auto-increment high-write PK' },
      { name: 'user_id', type: 'CHAR(36)', nullable: false, key: 'FK', notes: 'FK -> users.id' },
      { name: 'provider_id', type: 'CHAR(36)', nullable: false, key: 'FK', notes: 'FK -> ai_providers.id' },
      { name: 'model_id', type: 'CHAR(36)', nullable: true, key: 'FK', notes: 'FK -> ai_models.id' },
      { name: 'request_type', type: "ENUM('ARENA','JUDGE','DEBATE','DOC_QA','HEALTH')", nullable: false, notes: 'Operation category' },
      { name: 'outcome', type: "ENUM('SUCCESS','RATE_LIMITED','TIMEOUT','ERROR','QUOTA_BLOCKED')", nullable: false, notes: 'Call outcome' },
      { name: 'input_tokens', type: 'INT UNSIGNED', nullable: false, defaultValue: '0', notes: 'Prompt tokens consumed' },
      { name: 'output_tokens', type: 'INT UNSIGNED', nullable: false, defaultValue: '0', notes: 'Completion tokens consumed' },
      { name: 'estimated_cost_usd', type: 'DECIMAL(12,6)', nullable: false, defaultValue: '0.000000', notes: 'Estimated spend' },
      { name: 'latency_ms', type: 'INT UNSIGNED', nullable: true, notes: 'Provider round-trip duration' },
      { name: 'error_summary', type: 'VARCHAR(255)', nullable: true, notes: 'Sanitized error message' },
      { name: 'created_at', type: 'TIMESTAMP', nullable: false, defaultValue: 'CURRENT_TIMESTAMP', notes: 'Event timestamp' },
    ],
    indexes: [
      { name: 'idx_usage_user_date', columns: ['user_id', 'created_at'], purpose: 'Daily quota enforcement & charts' },
      { name: 'idx_usage_provider_outcome', columns: ['provider_id', 'outcome', 'created_at'], purpose: 'Error logs & health analytics' },
    ],
    foreignKeys: [
      { column: 'user_id', refTable: 'users', refColumn: 'id', onDelete: 'CASCADE' },
      { column: 'provider_id', refTable: 'ai_providers', refColumn: 'id', onDelete: 'RESTRICT' },
      { column: 'model_id', refTable: 'ai_models', refColumn: 'id', onDelete: 'SET NULL' },
    ],
  },
  {
    id: 'user_feedback',
    name: 'user_feedback',
    domain: 'Usage & Governance',
    summary: 'User ratings, helpfulness signals, and factual-issue reports linked to individual model responses.',
    engine: 'InnoDB',
    x: 40, y: 550, w: 190, h: 72,
    columns: [
      { name: 'id', type: 'CHAR(36)', nullable: false, key: 'PK', notes: 'UUID primary key' },
      { name: 'user_id', type: 'CHAR(36)', nullable: false, key: 'FK', notes: 'FK -> users.id' },
      { name: 'model_response_id', type: 'CHAR(36)', nullable: false, key: 'FK', notes: 'FK -> model_responses.id' },
      { name: 'rating', type: "ENUM('HELPFUL','NOT_HELPFUL','FLAGGED')", nullable: false, notes: 'Discrete human feedback' },
      { name: 'comment', type: 'VARCHAR(1000)', nullable: true, notes: 'Optional user explanation' },
      { name: 'created_at', type: 'TIMESTAMP', nullable: false, defaultValue: 'CURRENT_TIMESTAMP', notes: 'Created timestamp' },
    ],
    indexes: [
      { name: 'uk_feedback_user_resp', columns: ['user_id', 'model_response_id'], unique: true, purpose: 'One active rating per response per user' },
    ],
    foreignKeys: [
      { column: 'user_id', refTable: 'users', refColumn: 'id', onDelete: 'CASCADE' },
      { column: 'model_response_id', refTable: 'model_responses', refColumn: 'id', onDelete: 'CASCADE' },
    ],
  },
];

export interface RelationEdge {
  from: string;
  to: string;
  label: string;
}

export const RELATION_EDGES: RelationEdge[] = [
  { from: 'users', to: 'user_roles', label: '1:N' },
  { from: 'roles', to: 'user_roles', label: '1:N' },
  { from: 'users', to: 'subscriptions', label: '1:1' },
  { from: 'users', to: 'user_provider_settings', label: '1:N' },
  { from: 'ai_providers', to: 'user_provider_settings', label: '1:N' },
  { from: 'ai_providers', to: 'ai_models', label: '1:N' },
  { from: 'users', to: 'conversations', label: '1:N' },
  { from: 'conversations', to: 'messages', label: '1:N' },
  { from: 'messages', to: 'model_responses', label: '1:N' },
  { from: 'ai_models', to: 'model_responses', label: '1:N' },
  { from: 'messages', to: 'response_evaluations', label: '1:N' },
  { from: 'response_evaluations', to: 'disagreements', label: '1:N' },
  { from: 'users', to: 'uploaded_documents', label: '1:N' },
  { from: 'uploaded_documents', to: 'document_chunks', label: '1:N' },
  { from: 'uploaded_documents', to: 'messages', label: '1:N' },
  { from: 'users', to: 'usage_logs', label: '1:N' },
  { from: 'ai_providers', to: 'usage_logs', label: '1:N' },
  { from: 'users', to: 'user_feedback', label: '1:N' },
  { from: 'model_responses', to: 'user_feedback', label: '1:N' },
];

export function generateTableDDL(table: TableDef): string {
  const lines: string[] = [];
  for (const col of table.columns) {
    const nullClause = col.nullable ? 'NULL' : 'NOT NULL';
    const defaultClause = col.defaultValue ? ` DEFAULT ${col.defaultValue}` : '';
    lines.push(`  \`${col.name}\` ${col.type} ${nullClause}${defaultClause}`);
  }
  const pkCols = table.columns.filter((c) => c.key === 'PK' || c.key === 'PK/FK').map((c) => `\`${c.name}\``);
  if (pkCols.length > 0) {
    lines.push(`  PRIMARY KEY (${pkCols.join(', ')})`);
  }
  for (const idx of table.indexes) {
    const colList = idx.columns.map((c) => `\`${c}\``).join(', ');
    if (idx.unique) {
      lines.push(`  UNIQUE KEY \`${idx.name}\` (${colList})`);
    } else {
      lines.push(`  KEY \`${idx.name}\` (${colList})`);
    }
  }
  for (const fk of table.foreignKeys) {
    lines.push(
      `  CONSTRAINT \`fk_${table.name}_${fk.column}\` FOREIGN KEY (\`${fk.column}\`) REFERENCES \`${fk.refTable}\` (\`${fk.refColumn}\`) ON DELETE ${fk.onDelete}`
    );
  }
  return `CREATE TABLE \`${table.name}\` (\n${lines.join(',\n')}\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;`;
}
