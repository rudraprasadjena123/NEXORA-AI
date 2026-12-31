import { useMemo, useState } from 'react';
import { Check, Copy, Download, FileCode2, ShieldCheck, Terminal, AlertCircle } from 'lucide-react';

import pomXml from '../../nexora-backend/pom.xml?raw';
import appYml from '../../nexora-backend/src/main/resources/application.yml?raw';
import envExample from '../../nexora-backend/.env.example?raw';
import dockerCompose from '../../nexora-backend/docker-compose.yml?raw';
import v1Sql from '../../nexora-backend/src/main/resources/db/migration/V1__init_schema.sql?raw';
import v2Sql from '../../nexora-backend/src/main/resources/db/migration/V2__seed_roles_and_providers.sql?raw';
import v4Sql from '../../nexora-backend/src/main/resources/db/migration/V4__firebase_auth_and_hardening.sql?raw';
import mainApp from '../../nexora-backend/src/main/java/ai/nexora/NexoraApplication.java?raw';
import userEntity from '../../nexora-backend/src/main/java/ai/nexora/entity/User.java?raw';
import roleEntity from '../../nexora-backend/src/main/java/ai/nexora/entity/Role.java?raw';
import subEntity from '../../nexora-backend/src/main/java/ai/nexora/entity/Subscription.java?raw';
import providerEntity from '../../nexora-backend/src/main/java/ai/nexora/entity/AiProvider.java?raw';
import upsEntity from '../../nexora-backend/src/main/java/ai/nexora/entity/UserProviderSetting.java?raw';
import convEntity from '../../nexora-backend/src/main/java/ai/nexora/entity/Conversation.java?raw';
import userRepo from '../../nexora-backend/src/main/java/ai/nexora/repository/UserRepository.java?raw';
import convRepo from '../../nexora-backend/src/main/java/ai/nexora/repository/ConversationRepository.java?raw';
import firebaseVerifier from '../../nexora-backend/src/main/java/ai/nexora/security/FirebaseAdminTokenVerifier.java?raw';
import firebaseFilter from '../../nexora-backend/src/main/java/ai/nexora/security/FirebaseAuthenticationFilter.java?raw';
import aesService from '../../nexora-backend/src/main/java/ai/nexora/security/AesEncryptionService.java?raw';
import securityConfig from '../../nexora-backend/src/main/java/ai/nexora/config/SecurityConfig.java?raw';
import authDtos from '../../nexora-backend/src/main/java/ai/nexora/dto/AuthDtos.java?raw';
import globalEx from '../../nexora-backend/src/main/java/ai/nexora/exception/GlobalExceptionHandler.java?raw';
import userAccountService from '../../nexora-backend/src/main/java/ai/nexora/service/UserAccountService.java?raw';
import authController from '../../nexora-backend/src/main/java/ai/nexora/controller/AuthController.java?raw';
import firebaseFilterTest from '../../nexora-backend/src/test/java/ai/nexora/security/FirebaseAuthenticationFilterTest.java?raw';
import aesTest from '../../nexora-backend/src/test/java/ai/nexora/security/AesEncryptionServiceTest.java?raw';

interface BackendFile {
  path: string;
  label: string;
  group: 'Setup & Flyway' | 'Entities & Repos' | 'Security & Auth' | 'Tests';
  description: string;
  content: string;
}

const BACKEND_FILES: BackendFile[] = [
  { path: 'nexora-backend/src/main/resources/db/migration/V1__init_schema.sql', label: 'V1__init_schema.sql', group: 'Setup & Flyway', description: 'Complete 17-table normalized MySQL 8 schema with PK/FK/UNIQUE/INDEX constraints.', content: v1Sql },
  { path: 'nexora-backend/src/main/resources/db/migration/V2__seed_roles_and_providers.sql', label: 'V2__seed_roles_and_providers.sql', group: 'Setup & Flyway', description: 'Seeds RBAC roles, official provider definitions, and initial model catalog (zero credentials).', content: v2Sql },
  { path: 'nexora-backend/src/main/resources/db/migration/V4__firebase_auth_and_hardening.sql', label: 'V4__firebase_auth_and_hardening.sql', group: 'Setup & Flyway', description: 'Non-destructive migration adding Firebase UID mapping, DB quotas, audit logs, research sources, and optional providers.', content: v4Sql },
  { path: 'nexora-backend/pom.xml', label: 'pom.xml', group: 'Setup & Flyway', description: 'Spring Boot 3.3.5, Java 21, Data JPA, Security, Flyway, MySQL 8, Firebase Admin SDK, OpenAPI, JUnit 5.', content: pomXml },
  { path: 'nexora-backend/src/main/resources/application.yml', label: 'application.yml', group: 'Setup & Flyway', description: 'Env-driven config, HikariCP pool, ddl-auto=validate, Flyway enabled, virtual threads.', content: appYml },
  { path: 'nexora-backend/docker-compose.yml', label: 'docker-compose.yml', group: 'Setup & Flyway', description: 'Local MySQL 8.0 service with persistent volume and healthcheck.', content: dockerCompose },
  { path: 'nexora-backend/.env.example', label: '.env.example', group: 'Setup & Flyway', description: 'Placeholder template for DB, Firebase Admin, AES-256 master key, optional providers, and research APIs.', content: envExample },
  { path: 'nexora-backend/src/main/java/ai/nexora/NexoraApplication.java', label: 'NexoraApplication.java', group: 'Setup & Flyway', description: 'Spring Boot main entry point.', content: mainApp },

  { path: 'nexora-backend/src/main/java/ai/nexora/entity/User.java', label: 'User.java', group: 'Entities & Repos', description: 'Core account entity mapped to Firebase UID with nullable password_hash and RBAC roles.', content: userEntity },
  { path: 'nexora-backend/src/main/java/ai/nexora/entity/Role.java', label: 'Role.java', group: 'Entities & Repos', description: 'RBAC role entity mapped to roles table.', content: roleEntity },
  { path: 'nexora-backend/src/main/java/ai/nexora/entity/Subscription.java', label: 'Subscription.java', group: 'Entities & Repos', description: 'Plan tier, daily request cap, and token budget per user.', content: subEntity },
  { path: 'nexora-backend/src/main/java/ai/nexora/entity/AiProvider.java', label: 'AiProvider.java', group: 'Entities & Repos', description: 'Provider metadata and health status.', content: providerEntity },
  { path: 'nexora-backend/src/main/java/ai/nexora/entity/UserProviderSetting.java', label: 'UserProviderSetting.java', group: 'Entities & Repos', description: 'Per-user encrypted BYOK key (ciphertext + random IV + last4 suffix).', content: upsEntity },
  { path: 'nexora-backend/src/main/java/ai/nexora/entity/Conversation.java', label: 'Conversation.java', group: 'Entities & Repos', description: 'Saved thread entity with soft-delete support.', content: convEntity },
  { path: 'nexora-backend/src/main/java/ai/nexora/repository/UserRepository.java', label: 'UserRepository.java', group: 'Entities & Repos', description: 'Firebase UID and safe legacy email lookup queries.', content: userRepo },
  { path: 'nexora-backend/src/main/java/ai/nexora/repository/ConversationRepository.java', label: 'ConversationRepository.java', group: 'Entities & Repos', description: 'Ownership-scoped paginated conversation queries.', content: convRepo },

  { path: 'nexora-backend/src/main/java/ai/nexora/security/FirebaseAdminTokenVerifier.java', label: 'FirebaseAdminTokenVerifier.java', group: 'Security & Auth', description: 'Verifies Firebase ID tokens (signature, issuer, audience, expiry, optional revocation).', content: firebaseVerifier },
  { path: 'nexora-backend/src/main/java/ai/nexora/security/FirebaseAuthenticationFilter.java', label: 'FirebaseAuthenticationFilter.java', group: 'Security & Auth', description: 'Stateless Bearer Firebase ID-token filter populating Spring Security context.', content: firebaseFilter },
  { path: 'nexora-backend/src/main/java/ai/nexora/security/AesEncryptionService.java', label: 'AesEncryptionService.java', group: 'Security & Auth', description: 'AES-256-GCM credential encryption with optional blank startup key.', content: aesService },
  { path: 'nexora-backend/src/main/java/ai/nexora/config/SecurityConfig.java', label: 'SecurityConfig.java', group: 'Security & Auth', description: 'Stateless filter chain with Firebase filter, rate limiter, strict headers, and minimal public allowlist.', content: securityConfig },
  { path: 'nexora-backend/src/main/java/ai/nexora/dto/AuthDtos.java', label: 'AuthDtos.java', group: 'Security & Auth', description: 'Identity DTOs for Firebase-authenticated user profiles.', content: authDtos },
  { path: 'nexora-backend/src/main/java/ai/nexora/exception/GlobalExceptionHandler.java', label: 'GlobalExceptionHandler.java', group: 'Security & Auth', description: 'Sanitized RFC 7807 ProblemDetail responses with correlation requestId.', content: globalEx },
  { path: 'nexora-backend/src/main/java/ai/nexora/service/UserAccountService.java', label: 'UserAccountService.java', group: 'Security & Auth', description: 'Idempotent Firebase provisioning, safe legacy email linking, and anonymized deletion.', content: userAccountService },
  { path: 'nexora-backend/src/main/java/ai/nexora/controller/AuthController.java', label: 'AuthController.java', group: 'Security & Auth', description: 'REST identity endpoints: GET /api/v1/auth/me and POST /api/v1/auth/sync.', content: authController },

  { path: 'nexora-backend/src/test/java/ai/nexora/security/FirebaseAuthenticationFilterTest.java', label: 'FirebaseAuthenticationFilterTest.java', group: 'Tests', description: 'JUnit 5 + Mockito tests for valid, expired, locked, and absent Firebase tokens.', content: firebaseFilterTest },
  { path: 'nexora-backend/src/test/java/ai/nexora/security/AesEncryptionServiceTest.java', label: 'AesEncryptionServiceTest.java', group: 'Tests', description: 'Verifies unique IV generation and exact round-trip decryption.', content: aesTest },
];

const GROUPS: BackendFile['group'][] = ['Setup & Flyway', 'Entities & Repos', 'Security & Auth', 'Tests'];

export function Phase2BackendView() {
  const [selectedPath, setSelectedPath] = useState(BACKEND_FILES[0].path);
  const [activeGroup, setActiveGroup] = useState<BackendFile['group'] | 'All'>('All');
  const [copied, setCopied] = useState(false);

  const visibleFiles = useMemo(
    () => (activeGroup === 'All' ? BACKEND_FILES : BACKEND_FILES.filter((f) => f.group === activeGroup)),
    [activeGroup]
  );

  const selected = BACKEND_FILES.find((f) => f.path === selectedPath) ?? BACKEND_FILES[0];

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(selected.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const handleDownload = () => {
    const blob = new Blob([selected.content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = selected.label;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-8">
      <div className="border-b border-slate-200 dark:border-slate-800 pb-4 space-y-1.5">
        <p className="text-sm font-medium text-indigo-600 dark:text-indigo-400">
          Phase 2 Deliverable · Generated in /nexora-backend/
        </p>
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
          MySQL 8 Schema, Spring Boot 3 Core & Authentication
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Browse, copy, or download the real Flyway migrations, JPA entities, ownership-scoped repositories, JWT/BCrypt authentication layer, AES-256-GCM encryption utility, and unit tests.
        </p>
      </div>

      {/* Group filter tabs */}
      <div className="flex items-center gap-1 flex-wrap p-1 rounded-lg bg-slate-200/70 dark:bg-slate-800/80 w-fit max-w-full">
        {(['All', ...GROUPS] as const).map((group) => (
          <button
            key={group}
            type="button"
            onClick={() => setActiveGroup(group)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeGroup === group
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            {group}
          </button>
        ))}
      </div>

      {/* File browser + Code viewer */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 divide-y divide-slate-200 dark:divide-slate-800 max-h-[600px] overflow-y-auto">
          {visibleFiles.map((file) => {
            const active = file.path === selected.path;
            return (
              <button
                key={file.path}
                type="button"
                onClick={() => setSelectedPath(file.path)}
                className={`w-full text-left px-4 py-3 flex items-start gap-2.5 transition-colors cursor-pointer ${
                  active
                    ? 'bg-indigo-50/80 dark:bg-indigo-950/40'
                    : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                }`}
              >
                <FileCode2
                  className={`w-4 h-4 mt-0.5 shrink-0 ${
                    active ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-400'
                  }`}
                />
                <div className="min-w-0">
                  <div className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {file.label}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    {file.group}
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        <div className="xl:col-span-8 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 overflow-hidden">
          <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100 break-all">
                {selected.path}
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{selected.description}</p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? 'Copied' : 'Copy'}
              </button>
              <button
                type="button"
                onClick={handleDownload}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-indigo-600 hover:bg-indigo-700 text-white cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Save File
              </button>
            </div>
          </div>
          <pre className="p-4 text-xs font-mono leading-relaxed overflow-auto max-h-[520px] bg-slate-950 text-slate-100">
            <code>{selected.content}</code>
          </pre>
        </div>
      </div>

      {/* Run, Security Safeguards & Common Errors */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
            <Terminal className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            How to Run Locally
          </div>
          <ol className="text-xs leading-relaxed text-slate-600 dark:text-slate-300 space-y-2 list-decimal list-inside">
            <li>Copy <span className="font-mono">nexora-backend/.env.example</span> to <span className="font-mono">.env</span> and set strong random values for DB, JWT, and AES keys.</li>
            <li>Start MySQL 8: <span className="font-mono">docker compose up -d</span></li>
            <li>Run unit tests: <span className="font-mono">mvn test</span></li>
            <li>Boot API (auto-runs Flyway V1 & V2): <span className="font-mono">mvn spring-boot:run</span></li>
          </ol>
        </div>

        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
            <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            Verified Safeguards
          </div>
          <ul className="text-xs leading-relaxed text-slate-600 dark:text-slate-300 space-y-2">
            <li>· Passwords hashed with BCrypt (cost 12); reset tokens stored as SHA-256 hashes only.</li>
            <li>· Provider API keys encrypted with AES-256-GCM and a fresh 12-byte IV per record.</li>
            <li>· Stateless Bearer JWT access tokens paired with HttpOnly refresh cookies and origin/header checks.</li>
            <li>· Strict origin-allowlist CORS, parameterized JPA queries, and sanitized RFC 7807 error responses.</li>
          </ul>
        </div>

        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
            <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400" />
            Common Setup Errors
          </div>
          <ul className="text-xs leading-relaxed text-slate-600 dark:text-slate-300 space-y-2">
            <li>· <strong>JWT_SECRET too short:</strong> Must Base64-decode to ≥ 32 bytes (<span className="font-mono">openssl rand -base64 48</span>).</li>
            <li>· <strong>AES key length mismatch:</strong> Must decode to exactly 32 bytes (<span className="font-mono">openssl rand -base64 32</span>).</li>
            <li>· <strong>Flyway checksum error:</strong> Never edit an already-applied migration; create <span className="font-mono">V3__...sql</span> instead.</li>
          </ul>
        </div>
      </div>
    </div>
  );
}
