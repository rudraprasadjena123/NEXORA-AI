# NEXORA AI

**One Question. Multiple Minds. Better Decisions.**

NEXORA AI is a multi-model and multi-agent AI intelligence platform. Send one question to multiple AI providers side by side, inspect disagreements with an independent AI Judge, run bounded debates, upload and query documents, or launch **Multi-Agent Studio** workflows (2, 4, 6, or 8 specialized roles across `PARALLEL`, `DEBATE`, `SEQUENTIAL`, `CONSENSUS`, and `RESEARCH_ASSISTED` strategies) with live SSE streaming, cooperative cancellation, hard call/token/round/time limits, and full evidence traceability.

## Architecture

This repository ships two synchronized runtimes:

1. **Web Application (`/src` + `/server.ts`)** — React 19, Vite, TypeScript, Tailwind CSS, Recharts, and Express preview server with live SSE streaming and multi-provider adapters. When `VITE_API_BASE_URL` is set, the frontend routes production API calls to Spring Boot with Firebase ID-token Bearer authentication. When unset, AI Studio preview mode uses the Express API and Firestore seamlessly.
2. **Production Spring Boot 3 Backend (`/nexora-backend`)** — Java 21, Spring Boot 3.3.5, Spring Security (Firebase Admin ID-token verification + per-user rate limiting + AES-256-GCM versioned BYOK encryption), Flyway MySQL 8.4 migrations (`V1`–`V7`, strict Hibernate `ddl-auto: validate`), `ModelRouter` (8 unified adapters), `MultiAgentCoordinator` (2–8 agents, 5 strategies, SSE streaming, owner-scoped cancellation), `ResearchService` (SSRF-validated Tavily/Brave search), `DocumentService` (Apache Tika upload & retrieval), `AiJudgeEngine`, and full conversation/evaluation/session persistence.

## Split Production Deployment (Vercel + Render / Railway + MySQL 8.4)

### 1. Provision Managed MySQL 8.4
Create a MySQL 8.4 database (Railway, Aiven, Cloud SQL, or another managed provider). Copy the TLS-enabled JDBC URL (for example `jdbc:mysql://HOST:PORT/nexora_ai?useSSL=true&sslMode=REQUIRED&serverTimezone=UTC`). Flyway automatically applies `V1` through `V7` on startup, and Hibernate validates every column against the schema.

### 2. Deploy Backend (Render or Railway)
- **Render**: Connect this repository and deploy with `render.yaml` (`rootDir: nexora-backend`, multi-stage non-root `Dockerfile`, health check `/actuator/health`).
- **Railway**: Connect this repository; `railway.toml` builds `nexora-backend/Dockerfile` with `/actuator/health`.

Required and optional backend environment variables (see `nexora-backend/.env.example` for defaults):

| Variable | Required | Description |
| --- | --- | --- |
| `SPRING_PROFILES_ACTIVE` | Yes | `prod` |
| `DB_URL` | Yes | TLS-enabled MySQL 8.4 JDBC URL |
| `DB_USERNAME` | Yes | Database username |
| `DB_PASSWORD` | Yes | Database password |
| `FIREBASE_PROJECT_ID` | Yes | Firebase project ID for ID-token verification |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | Recommended | Service account JSON for token revocation checks and remote account deletion |
| `ENCRYPTION_MASTER_KEY` | Yes (for BYOK) | Base64 32-byte AES-256-GCM key (`openssl rand -base64 32`) |
| `CORS_ALLOWED_ORIGINS` | Yes | Exact Vercel HTTPS origin (no trailing slash, no `*`) |
| `GEMINI_API_KEY` | Optional | Google Gemini API key |
| `GROQ_API_KEY` | Optional | Groq Cloud API key |
| `OPENROUTER_API_KEY` | Optional | OpenRouter API key |
| `OPENAI_API_KEY` | Optional | OpenAI API key |
| `ANTHROPIC_API_KEY` | Optional | Anthropic API key |
| `CEREBRAS_API_KEY` | Optional | Cerebras API key |
| `CLOUDFLARE_ACCOUNT_ID` / `CLOUDFLARE_API_TOKEN` | Optional | Cloudflare Workers AI credentials |
| `RESEARCH_SEARCH_PROVIDER` | Optional | `auto`, `tavily`, or `brave` |
| `TAVILY_API_KEY` / `BRAVE_SEARCH_API_KEY` | Optional | Enables live web grounding in Research & `RESEARCH_ASSISTED` multi-agent runs |
| `OLLAMA_ENABLED` / `OLLAMA_BASE_URL` | Optional | Disabled by default in production (`false`) |

### 3. Deploy Frontend (Vercel)
Import this repository into Vercel (configured automatically by `vercel.json`):
- Build command: `npm run build`
- Output directory: `dist`
- Set `VITE_API_BASE_URL` to your deployed Spring Boot HTTPS URL (no trailing slash, e.g. `https://nexora-ai-backend.onrender.com`).
- Update `CORS_ALLOWED_ORIGINS` on Render/Railway to match your final Vercel domain.

## Local Development

```bash
npm install
npm run dev
```

The interactive app and Express preview API run on `http://localhost:3000`.

### Optional Local MySQL 8.4 (Spring Boot)

```bash
cd nexora-backend
cp .env.example .env
docker compose up -d mysql
mvn spring-boot:run
```

## Verification Commands

```bash
npm run lint    # TypeScript type-check
npm test        # Automated Node unit tests
npm run build   # Production Vite build (code-split)
```

For the Spring Boot backend (run locally with Java 21 + Maven + Docker, or in GitHub Actions CI):

```bash
mvn -f nexora-backend/pom.xml -B test
```

## Multi-Agent Guarantees

- **5 Strategies × 2 / 4 / 6 / 8 Agents**: `PARALLEL`, `DEBATE`, `SEQUENTIAL`, `CONSENSUS`, and `RESEARCH_ASSISTED`.
- **Quota & Cost Integrity**: Strictly charges 1 daily quota unit per actual model call (reserves upfront, refunds unused calls on completion/cancel). When model pricing is not seeded, costs are stored as `NULL` and displayed as `unknown` — never `$0`.
- **Hard Limits**: Server-side ceilings on calls (`MA_MAX_TOTAL_CALLS`), rounds (`MA_MAX_ROUNDS`), tokens, and wall-clock time.
- **Security & Isolation**: Every session, execution, evidence link, conversation, and document is scoped to the authenticated Firebase user. Cross-user IDs return `404`.
- **Safe Cancellation**: Owner-verified cooperative cancellation via `POST /api/v1/multi-agent/sessions/{id}/cancel` and SSE disconnect propagation.
