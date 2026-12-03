# FollowUp Desk

An AI customer-service desk. Customers write in by **web chat** or **email**. The AI answers from the business's knowledge base, **follows up softly** when a customer goes quiet, and **hands over to a person** when it should. Agents work from a dashboard.

This is the **application source only**: no CI, Docker, infrastructure or deployment. Adding those, stage by stage, is the exercise.

| Folder | What | Stack |
|---|---|---|
| `backend/` | REST API, AI conversation loop, follow-up scheduler, email in/out, database migrations, tests | Node 22, TypeScript, Express 5, PostgreSQL 16, Zod, AWS SDK v3 (Bedrock, SES), Vitest |
| `frontend/` | Customer chat page and agent dashboard | React 19, React Router, Vite, Vitest + Testing Library, oxlint |

## Requirements

- Node.js 22 (`node -v`)
- PostgreSQL 16, running on your machine

## Set up the database

Create a user, an app database, and a separate test database (the tests wipe it every run):

```sh
psql -U postgres -c "CREATE USER followup WITH PASSWORD 'followup' CREATEDB;"
psql -U postgres -c "CREATE DATABASE followup OWNER followup;"
psql -U postgres -c "CREATE DATABASE followup_test OWNER followup;"
```

## Run it

```sh
# API on http://localhost:3000
cd backend
npm ci
cp ../.env.example .env      # read automatically by `npm run dev` and `npm run migrate`
npm run migrate              # creates the tables and a sample knowledge base
npm run dev

# Web app on http://localhost:5173 (forwards /api to :3000). In a second terminal:
cd frontend
npm ci
npm run dev
```

- Customer chat: <http://localhost:5173/support>
- Agent dashboard: <http://localhost:5173/login>, signing in as `admin@example.com` / `admin-password-123` (from `.env`)

Locally, the AI and email are **simulated**: `AI_PROVIDER=fake` and `MAIL_PROVIDER=fake`. The fake AI follows the same rules as the real prompt using keywords:

- Ask about delivery or payment methods → it answers.
- "I want a refund" or "speak to a person" → it escalates.
- "thanks, all sorted" → it resolves.

To try inbound email without a mail server:

```sh
curl -X POST localhost:3000/api/dev/inbound-email -H 'content-type: application/json' \
  -d '{"from":"ada@example.com","name":"Ada","subject":"Delivery","text":"How much is delivery?"}'
curl localhost:3000/api/dev/outbox      # emails the app "sent"
```

These dev routes only exist when `NODE_ENV` is not `production`.

## Check it

```sh
cd backend  && npm run typecheck && npm test && npm run build    # 59 tests; uses followup_test
cd frontend && npm run lint && npm run typecheck && npm test && npm run build
```

## Production build

```sh
cd frontend && npm run build                  # → frontend/dist
cd backend && npm run build                   # → backend/dist
NODE_ENV=production STATIC_DIR=../frontend/dist npm start   # runs migrations, then serves the API and the web app on :3000
```

In production, `AUTH_SECRET` and the database settings are required, and the dev routes are off.

## Configuration (environment variables)

| Variable | Default (dev) | Meaning |
|---|---|---|
| `DATABASE_URL` | `postgres://followup:followup@localhost:5432/followup` | Or `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` separately |
| `DB_SSL_CA` | (none) | Path to a CA bundle to require verified TLS to the database (e.g. Amazon RDS) |
| `AUTH_SECRET` | dev value | Signs agent sessions. **Required in production** |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | (none) | First agent, created on start-up if there are no agents |
| `PUBLIC_BASE_URL` | `http://localhost:5173` | Used in chat links sent by email |
| `STATIC_DIR` | (none) | Folder with the built frontend, served by the API |
| `AI_PROVIDER` | `fake` | `bedrock` for Claude on Amazon Bedrock (needs AWS credentials and `AWS_REGION`) |
| `BEDROCK_MODEL_ID` | `us.anthropic.claude-haiku-5-5` | Bedrock model or inference profile |
| `MAIL_PROVIDER` | `fake` | `ses` for Amazon SES |
| `MAIL_FROM` | `support@example.com` | Sender address; replies go to `reply+<token>@INBOUND_DOMAIN` |
| `INBOUND_DOMAIN` | `example.com` | Domain that receives customer email |
| `INBOUND_TOPIC_ARN` | (none) | If set, inbound-email webhooks must come from this SNS topic |
| `WORKER_ENABLED`, `WORKER_INTERVAL_SECONDS` | `true`, `60` | Follow-up scheduler |
| `PORT`, `APP_VERSION`, `LOG_REQUESTS` | `3000`, `dev`, `true` | |

The app exposes `GET /healthz` (liveness and version) and `GET /readyz` (database reachable), and writes JSON logs to stdout.

## Where to look in the code

| File | What it does |
|---|---|
| `backend/src/services/conversation.ts` | How the AI answers: one request at a time, escalation on failure |
| `backend/src/services/followups.ts` | Soft follow-ups: delay, business hours, limits, exactly-once sending |
| `backend/src/ai/prompts.ts` | The prompts and safety rules |
| `backend/src/ai/bedrock.ts` | Claude on Bedrock, with structured output via a forced tool |
| `backend/src/email/` | Sending (SES), receiving (SNS webhook with signature checks), parsing replies |
| `backend/migrations/001_init.sql` | The database schema |
| `frontend/src/pages/` | Customer pages (Support, Chat) and agent pages (Inbox, Request, Knowledge, Settings) |
