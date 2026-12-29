# Housing Scout

An intelligent, senior-accessible affordable housing aggregation, evaluation, and collaborative triage platform built to surface affordable rentals, state-sponsored lotteries, and open waitlists across Long Island (Nassau & Suffolk), New York City (Queens & Brooklyn), and Greater Boston / Massachusetts.

> **Source Specification:** Parsed, reviewed, and structured for Spec-Driven Development (SDD) from the [Housing Scout — Product & Technical Specification](https://docs.google.com/document/d/1BZxLKc0pwJOtPRzdWI18xh-OWCQ_pHBrXuSpAk7Q5XU/edit?tab=t.0).

## Repository Layout (Spec-Driven Development)

```text
.
├── .nvmrc                                    # Node.js 26 Active LTS (>=26.0.0)
├── AGENTS.md                                 # Agentic coding rules & locked architectural invariants
├── specs/
│   ├── 00-overview.md                        # Product vision, senior persona, cost budget, monorepo map
│   ├── 01-data-model.md                      # PostgreSQL 18 + Drizzle schema, HUD table, constraints & indexes
│   ├── 02-auth-and-collaboration.md          # Better Auth, RBAC, 7-day capability invitations
│   ├── 03-hunt-setup-and-memory.md           # Setup Wizard, Memory v1, Stage 3 Miner & linear rollback
│   ├── 04-ingestion-adapters.md              # Strategy adapters, seen_listings hash gate, inbound email
│   ├── 05-evaluation-pipeline-and-ami.md     # Stage 1 Extractor, Hard Filter Gate, Stage 2 Judge, HUD AMI
│   ├── 06-api-contract.md                    # Fastify 5 + Zod API specification & webhook security
│   ├── 07-frontend-ux-and-digests.md         # Senior-friendly React 19 UI, voice notes, digests & HMAC links
│   ├── 08-observability-security-and-ops.md  # OpenTelemetry -> Sentry v11, Docker, Cloud Run Service/Job
│   ├── 09-milestones-and-tasks.md            # Small, testable increments (M1-M9) & exit verification gates
│   └── 10-spec-review-and-open-decisions.md  # Review findings, applied fixes & locked owner decisions
└── docs/
    └── adr/                                  # Architecture Decision Records (0001-0010)
```

## Planned Monorepo Workspace Blueprint (`M1+`)

```text
apps/
  api/        # Fastify 5 REST API, webhooks, Better Auth, production SPA host
  web/        # Vite + React 19 SPA (TanStack Router/Query, Tailwind, shadcn/ui)
  worker/     # Headless CLI / Cloud Run Job for nightly ingestion & digests
packages/
  db/         # Drizzle ORM schema, PostgreSQL 18 migrations, FY26 HUD seeds & queries
  shared/     # Shared Zod schemas, runtime enum tuples, timezone helpers & types
  pipeline/   # Ingestion adapters, Hard Filter, Gemini chains & synthetic evals
```

## Building in Small, Testable Increments

1. Run `nvm use` (activates Node.js 26 LTS per `.nvmrc`).
2. Follow [`specs/09-milestones-and-tasks.md`](./specs/09-milestones-and-tasks.md) sequentially across **Milestones M1–M9**, verifying each increment's automated test gate before advancing.
3. Keep [`AGENTS.md`](./AGENTS.md), [`specs/`](./specs/00-overview.md), and [`docs/adr/`](./docs/adr/README.md) synchronized with any schema or contract changes.
