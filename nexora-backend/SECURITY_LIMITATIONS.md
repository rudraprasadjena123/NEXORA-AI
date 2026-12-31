# NEXORA AI — Remaining Security Limitations (Phase 3)

This document transparently lists security limitations that remain open after Phase 2 hardening and Phase 3 AI Provider Infrastructure.

1. **Per-instance burst rate limiter (`UserRateLimitFilter`)**
   - Burst limiting currently uses an in-memory sliding window per JVM instance (`ConcurrentHashMap`).
   - Across multiple horizontal replicas, a client can multiply its effective burst limit by the replica count.
   - **Mitigation for production**: Move burst rate limiting to Redis or an upstream API gateway/WAF. Daily persistent quotas are already atomic and database-backed in MySQL (`daily_user_quotas`).

2. **Firebase Admin SDK IAM dependency (revocation & remote deletion)**
   - Verifying ID-token signatures, issuer, audience, and expiry works with `FIREBASE_PROJECT_ID` alone (no IAM role).
   - Token revocation checks (`FIREBASE_CHECK_REVOKED=true`) require `roles/firebaseauth.viewer` on a user-owned Firebase/GCP project.
   - Remote Firebase Auth deletion & refresh-token revocation (`FIREBASE_DELETE_REMOTE_USER=true`) require `roles/firebaseauth.admin` on a user-owned project.
   - **Safeguard in place**: Even when remote deletion is disabled or fails, the Firebase UID is permanently recorded in `blocked_identities` (`V5`) and `UserAccountService` rejects every future login/auto-provisioning attempt with `403 Forbidden`. A `retryRemoteDeletion(firebaseUid)` method exists for operational retry once IAM is available.

3. **Real MySQL 8.4 verification pending local/CI execution**
   - The AI Studio preview container has Node.js only (no Java, Maven, Docker, or MySQL).
   - Flyway `V1–V5` migrations and `QuotaServiceConcurrencyTest` have **not** yet been executed against an actual MySQL 8.4 engine inside this container. Run `docker compose -f nexora-backend/docker-compose.yml up -d` and `mvn -f nexora-backend/pom.xml -B test` locally / in CI before production cutover.

4. **AES-256-GCM key rotation operational workflow**
   - `AesEncryptionService` supports versioned keys (`ENCRYPTION_KEY_VERSION`, `ENCRYPTION_PREVIOUS_KEYS`), fresh 12-byte random nonces, 128-bit GCM auth tags, and optional AAD binding (`userId:providerId`).
   - Automated background re-encryption job for migrating stored `user_provider_settings` rows from older `key_version` values is not yet scheduled; operators must trigger re-encryption when rotating keys before removing old keys from `ENCRYPTION_PREVIOUS_KEYS`.

5. **Model cost & quota telemetry**
   - `usage_logs.estimated_cost_usd` currently defaults to `0.000000` until verified per-provider pricing tables are synced from official provider billing sheets. No invented prices or free quotas are assumed.

6. **Upstream AI provider data residency & prompt injection**
   - External LLM providers process user prompts under their respective API terms.
   - Web research excerpts and document chunks are framed with explicit `<untrusted_web_source>` / `<document_data>` delimiters, which reduces—but cannot mathematically eliminate—indirect prompt injection risk.

7. **Preview vs. Spring Boot cutover**
   - `server.ts` / `server/` remains the live AI Studio preview server. Do not treat the Express preview backend and Spring Boot backend as sharing the same quota/audit state; migrate the React API client in Phase 4 after local MySQL 8.4 + Maven verification passes.
