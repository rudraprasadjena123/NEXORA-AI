# NEXORA AI

**One Question. Multiple Minds. Better Decisions.**

NEXORA AI is a multi-model and multi-agent AI intelligence platform. Send one question to multiple AI providers side by side, inspect disagreements with an independent AI Judge, run bounded debates, upload and query documents, or launch **Multi-Agent Studio** workflows (2, 4, 6, or 8 specialized roles across `PARALLEL`, `DEBATE`, `SEQUENTIAL`, `CONSENSUS`, and `RESEARCH_ASSISTED` strategies) with live SSE streaming, cooperative cancellation, hard call/token/round/time limits, and full evidence traceability.

## Architecture

This repository ships two synchronized runtimes:

1. **Web Application (`/src` + `/server.ts`)** — React 19, Vite, TypeScript, Tailwind CSS, Recharts, and Express preview server with live SSE streaming and multi-provider adapters. When `VITE_API_BASE_URL` is set, the frontend routes production API calls to Spring Boot with Firebase ID-token Bearer authentication. When unset, AI Studio preview mode uses the Express API and Firestore seamlessly.
2. **Production Spring Boot 3 Backend (`/nexora-backend`)** — Java 21, Spring Boot 3.3.5, Spring Security (Firebase Admin ID-token verification + per-user rate limiting + AES-256-GCM versioned BYOK encryption), Flyway MySQL 8.4 migrations (`V1`–`V7`, strict Hibernate `ddl-auto: validate`), `ModelRouter` (8 unified adapters), `MultiAgentCoordinator` (2–8 agents, 5 strategies, SSE streaming, owner-scoped cancellation), `ResearchService` (SSRF-validated Tavily/Brave search), `DocumentService` (Apache Tika upload & retrieval), `AiJudgeEngine`, and full conversation/evaluation/session persistence.

## Deploy on Render (Free Node Web Service)

This app deploys as a single Node.js web service (`server.ts`) that serves both the built Vite frontend (`dist/`) and the `/api/v1/*` API on the same origin. `VITE_API_BASE_URL` is **not needed**.

1. Push this repository to GitHub or GitLab.
2. In Render, click **New → Blueprint** and select this repository. Render reads `render.yaml` automatically (`plan: free`, build `npm install --include=dev && npm run build`, start `npm start`, health check `/api/v1/health`, `NODE_ENV=production`).
3. Fill in the prompted secret environment variables (`sync: false`):
   - **Required for AI**: `GEMINI_API_KEY`
   - **Optional extra AI providers**: `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`
   - **Optional persistent billing/usage in Firestore**: `FIREBASE_SERVICE_ACCOUNT_JSON`, `BILLING_STATE_SECRET` (project ID and database ID are read automatically from `firebase-applet-config.json`)
   - **Optional real-money Razorpay billing (₹20/month INR)**: `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`
4. Click **Apply**. Once live, Render verifies `GET /api/v1/health` and serves the full app over HTTPS.
5. In Firebase Console → **Authentication → Settings → Authorized domains**, add your `*.onrender.com` hostname so Google/GitHub sign-in works.
6. *(Optional)* If you use Razorpay webhooks, point the webhook URL to `https://<your-service>.onrender.com/api/v1/plans/webhook`.

*(Note: On Render's free tier, the service sleeps after inactivity and wakes on the next request. If `FIREBASE_SERVICE_ACCOUNT_JSON` is omitted, billing/usage/order state uses an in-memory fallback that resets on restart.)*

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
