# NEXORA AI — Express → Spring Boot Migration Checklist (Phase 3)

> **Status**: Preview (`server.ts` + `server/`) remains **100% intact** and serves the AI Studio preview.
> **Target**: `React Frontend → Spring Boot (nexora-backend) → MySQL 8.4 + Firebase Auth + AI Providers`.
> **Rule**: Do **not** cut over the React production API or delete `server/` until Maven tests and real MySQL 8.4 verification pass and Phase 4 is approved.

## Endpoint Compatibility Matrix

| Express Endpoint (`server.ts`) | Spring Boot Endpoint (`nexora-backend`) | Auth Required | Phase 3 Status | Notes |
|---|---|---|---|---|
| `GET /api/v1/health` | `GET /api/v1/health` | Public (optional Bearer) | ✅ Implemented | Reports `healthyProviders`, `configuredProviders`, and circuit state excluding disabled Ollama. |
| `GET /api/v1/providers` | `GET /api/v1/providers` | Public (optional Bearer) | ✅ Implemented | All 8 unified adapters (Ollama disabled by default); exposes verified metadata & health. |
| *(Firebase client auth only)* | `GET /api/v1/auth/me` | Firebase ID token | ✅ Implemented | Verifies Firebase ID token (`exp`, `iss`, `aud`, optional revocation); maps `firebase_uid` to MySQL `users`. |
| *(Firebase client auth only)* | `POST /api/v1/auth/sync` | Firebase ID token | ✅ Implemented | Idempotent user provisioning; rejects `blocked_identities` permanently with `403`. |
| `GET /api/v1/usage/summary` | `GET /api/v1/usage/summary` | Firebase ID token | ✅ Implemented | Real MySQL aggregation from `usage_logs` and `daily_user_quotas`. |
| `POST /api/v1/arena/ask` | `POST /api/v1/arena/ask` | Firebase ID token | ✅ Implemented | Parallel dispatch, DB-backed quota, family dedupe, provider fallback, `maxAgents` (1–8). |
| `POST /api/v1/arena/stream` | `POST /api/v1/arena/stream` | Firebase ID token | ✅ Implemented | True unbuffered upstream SSE/NDJSON chunk streaming (`model.start`, `model.delta`, `model.usage`, `model.done`, `model.error`, `complete`) with client cancel propagation. |
| `GET /api/v1/profile` | `GET /api/v1/profile` | Firebase ID token | ✅ Implemented | Returns Firebase-mapped profile + DB quota snapshot. |
| `PUT /api/v1/profile` | `PUT /api/v1/profile` | Firebase ID token | ✅ Implemented | Validated display name & theme update + audit log. |
| `PUT /api/v1/profile/password` | *(Removed by design)* | — | 🚫 Retired | Password changes are managed exclusively by Firebase Authentication. |
| `DELETE /api/v1/profile` | `DELETE /api/v1/profile` | Firebase ID token | ✅ Implemented | `PENDING` → `COMPLETED`/`FAILED` lifecycle, `blocked_identities` guard, anonymizes PII, optional remote Firebase Auth revocation/delete (`200`/`202`). |
| `POST /api/v1/evaluations/judge` | `POST /api/v1/evaluations/judge` | Firebase ID token | ✅ Implemented | DB-backed quota & `usage_logs` persistence. |
| `POST /api/v1/debate/run` | `POST /api/v1/debate/run` | Firebase ID token | ⏳ Phase 4 | Needs multi-round debate controller + verdict persistence. |
| `POST /api/v1/documents/analyze` | `POST /api/v1/documents/analyze` | Firebase ID token | ⚠️ Partial Parity | Supports owned `documentId` (`KEYWORD` retrieval) & inline `textContent`; multipart Apache Tika upload + chunk persistence queued for Phase 4. |
| *(Firestore in preview)* | `GET/POST/PUT/DELETE /api/v1/conversations` | Firebase ID token | ✅ Implemented | Strict `userId` isolation + DTO responses (fixes `LazyInitializationException`). |
| *(Not in Express)* | `ResearchService` (`TavilySearchProvider`, `BraveSearchProvider`) | Internal service | ✅ Core Built | Needs REST controller endpoint + UI wiring in Phase 4. |

## Feature & Architecture Checklist

- [x] Preserve `server.ts`, `server/`, and `src/` preview intact
- [x] Replace custom Spring Boot JWT/password auth with Firebase Admin SDK ID-token verification
- [x] Add `V4__firebase_auth_and_hardening.sql` & `V5__deletion_lifecycle_and_crypto_versioning.sql` (V1–V4 untouched)
- [x] Safe account deletion lifecycle (`PENDING`/`COMPLETED`/`FAILED`) + `blocked_identities` re-provisioning guard
- [x] AES-256-GCM versioned keyring rotation, fresh 12-byte random IV, 128-bit auth tag, optional AAD binding
- [x] Upgrade `docker-compose.yml` to `mysql:8.4`
- [x] Unified `AIProvider` + `AbstractHttpAIProvider` + `SseStreamReader` + `CircuitBreaker` + `ProviderErrorMapper` + `OpenAiCompatibleSupport`
- [x] All 8 adapters migrated to true upstream SSE/NDJSON streaming with configurable `baseUrl`
- [x] `ModelRouter` 1–8 agent routing, vision filtering, family deduplication, circuit exclusion, fallback streaming
- [x] Replace in-memory quota map with atomic MySQL `daily_user_quotas` (+ concurrency test added)
- [ ] Run `mvn -f nexora-backend/pom.xml -B test` & Docker MySQL 8.4 integration check (local / CI — unavailable in this Node-only container)
- [ ] Phase 4: Port `POST /api/v1/debate/run`, Tika multipart uploads, idempotency replay cache, Research REST endpoint
- [ ] Phase 4: Switch React frontend API client to Spring Boot + attach Firebase ID token Bearer header
- [ ] Phase 4: Verify full parity before retiring Express production server
