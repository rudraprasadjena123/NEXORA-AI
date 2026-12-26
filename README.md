# NEXORA AI

**One Question. Multiple Minds. Better Decisions.**

NEXORA AI is a multi-model AI intelligence platform that lets you send one question to multiple AI providers, stream responses side by side, inspect disagreements with an independent AI Judge, run bounded 1-round debates, analyze uploaded documents, manage conversation history, configure profile preferences, and monitor API usage.

## Architecture

This repository ships two synchronized runtimes:

1. **Interactive Web Application (`/src` + `/server.ts`)** — React 19, Vite, TypeScript, Tailwind CSS, Recharts, and Express backend with live parallel SSE streaming (`/api/v1/arena/stream`) and server-side adapters for **Google Gemini**, **Groq Cloud**, **OpenRouter (`:free`)**, **OpenAI**, **Anthropic Claude**, and optional **Ollama Local**.
2. **Production Spring Boot 3 Backend (`/nexora-backend`)** — Java 21, Spring Boot 3, Spring Security (BCrypt + JWT + AES-256-GCM encryption), Flyway MySQL 8 migrations (`V1`–`V3`, 17 normalized tables), JPA repositories, `ModelRouter`, `AiJudgeEngine`, `DocumentExtractor`, SSE streaming (`SseEmitter`), and REST controllers for auth, providers, arena, judge/evaluations, documents, conversations, usage, and profile settings.

## Split Production Deployment (Vercel + Render / Railway + MySQL 8)

### 1. Provision Managed MySQL 8
Create a MySQL 8 database on Railway, Aiven, PlanetScale/TiDB MySQL-compatible, or your preferred managed provider. Copy the TLS-enabled JDBC URL (e.g. `jdbc:mysql://HOST:PORT/nexora_ai?useSSL=true&sslMode=REQUIRED&serverTimezone=UTC`). Flyway runs `V1`, `V2`, and `V3` automatically on startup.

### 2. Deploy Backend (Render or Railway)
- **Render**: Connect this repository and deploy via the included `render.yaml` (`rootDir: nexora-backend`, multi-stage `Dockerfile`, health check `/actuator/health`).
- **Railway**: Connect this repository; Railway detects `railway.toml` and builds `nexora-backend/Dockerfile` with `/actuator/health`.

Set these backend environment variables:

| Variable | Required | Description |
| --- | --- | --- |
| `SPRING_PROFILES_ACTIVE` | Yes | `prod` |
| `DB_URL` | Yes | TLS-enabled MySQL 8 JDBC URL |
| `DB_USERNAME` | Yes | Database username |
| `DB_PASSWORD` | Yes | Database password |
| `JWT_SECRET` | Yes | Random secret (minimum 32 bytes) |
| `ENCRYPTION_MASTER_KEY` | Yes | 32-byte base64 AES-256-GCM key |
| `CORS_ALLOWED_ORIGINS` | Yes | Exact Vercel HTTPS origin (no trailing slash) |
| `GEMINI_API_KEY` | Optional | Google Gemini API key |
| `GROQ_API_KEY` | Optional | Groq Cloud free-tier API key |
| `OPENROUTER_API_KEY` | Optional | OpenRouter `:free` API key |
| `OPENAI_API_KEY` | Optional | OpenAI API key (`gpt-6.2-sol`, `gpt-6.1-terra`, `gpt-6-luna`) |
| `ANTHROPIC_API_KEY` | Optional | Anthropic API key (`claude-sonnet-5-6`, `claude-haiku-5-5`, `claude-opus-5-6`) |
| `OLLAMA_BASE_URL` | Optional | Local `http://127.0.0.1:11434` in dev, or public HTTPS Ollama tunnel/server in cloud hosting |

### 3. Deploy Frontend (Vercel)
Import this repository into Vercel (configured automatically by `vercel.json`):
- Build command: `npm run build`
- Output directory: `dist`
- Set `VITE_API_BASE_URL` to your deployed backend HTTPS URL (no trailing slash, e.g. `https://nexora-ai-backend.onrender.com`).
- Update `CORS_ALLOWED_ORIGINS` on Render/Railway to match your final Vercel domain.

## Local Development

```bash
npm install
npm run dev
```

The interactive app and Express API run on `http://localhost:3000`.

### Optional Local MySQL 8 (Spring Boot)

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

For the Spring Boot backend:

```bash
mvn -f nexora-backend/pom.xml -B test
```

## Security Notes

- API keys live exclusively on the server and are never bundled into frontend builds or entered in UI forms.
- Access tokens stay in memory only (`src/lib/apiClient.ts`) — never persisted in `localStorage`.
- Both Express (`ALLOWED_ORIGINS`) and Spring Boot (`CORS_ALLOWED_ORIGINS`) enforce exact-origin CORS allowlists with no wildcard `*`.
- Document uploads validate magic bytes, sanitize filenames against path traversal, and cap size at 10 MB.
- `vercel.json` and `server.ts` emit baseline `X-Content-Type-Options`, `Referrer-Policy`, and `Permissions-Policy` headers.
