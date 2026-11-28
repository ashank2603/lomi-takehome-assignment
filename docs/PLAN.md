# Plan and status

The plan this project was built from, kept up to date with what actually shipped. The *why* behind each design choice is in the [README](../README.md); day-to-day working notes are in [readme-dev.md](../readme-dev.md); the original brief is in [ASSIGNMENT.md](ASSIGNMENT.md).

Status: ✅ done · ⏳ pending · 🔜 next

## Goal

PDFs go in, an LLM extracts each document type's fields, and a signed-in reviewer approves or corrects every value against the exact passage it came from. When a revised PDF arrives, reviews whose evidence is unchanged carry over; everything else returns to review with the previous value beside it. Every upload and decision is attributable to a person.

## Architecture

```
Browser ─▶ Next.js (web) ─/api proxy─▶ Fastify API ─▶ Postgres (system of record)
                                            └─▶ Redis (BullMQ) ◀─ worker ─▶ Groq LLM
```

| Piece | Choice |
|---|---|
| Monorepo | pnpm 12 workspaces + Turborepo (build, typecheck, lint, test wired through `turbo.json`) |
| API | Fastify 5 + TypeScript, Prisma 6 on Postgres 16 |
| Queue | BullMQ on Redis 7, used only to deliver work |
| Worker | Separate process: the only one that parses PDFs and calls the LLM |
| Extraction | `unpdf` text, Groq `openai/gpt-oss-120b` with strict JSON schema, zod-validated |
| Web | Next.js 16 App Router, shadcn/ui (Rhea style, Base UI), Tailwind v4, TanStack Query, dark mode |
| Auth | Better Auth 1.7.28, email + password, sign-up disabled, accounts seeded from `fixtures/users.json` |

## Invariants (the behaviors the brief tests)

| # | Invariant | How it's met |
|---|---|---|
| I1 | Upload never waits for the LLM | API commits a `queued` row, enqueues, returns 201 |
| I2 | Restart/kill → completes or visibly retryable | Heartbeat lease (10s); reconciler requeues after 45s; `failed` after 3 lost attempts |
| I3 | Same version twice → no duplicates | Fencing token (`attempt_id`) on claim and commit; `UNIQUE(version_id, field_key)`; insert-only values |
| I4 | Failure is a state | `failed` + message + attempt row; `POST /documents/:id/retry` |
| I5 | `FLUSHALL` loses nothing | Postgres is the durable queue; reconciler rebuilds Redis |
| I6 | Evidence must be verbatim in that version's text | Normalized substring check (`packages/core`); miss → gap `evidence_not_found` |
| I7 | Unfound field → gap with reason | Schema allows `found: false` + reason |
| I8 | Version N uses version N's text | `parsed_text` stored once per version |
| I9 | Nothing old is deleted | Append-only values, reviews and audit events; history read-only (409) |
| I10 | Every action is attributable | `uploaded_by`, `reviewer_id`, append-only `audit_events` in the same transaction |

## Decisions taken

| Decision | Choice |
|---|---|
| Correction model | Annotation beside the immutable extraction; trusted value = latest correction, else extraction |
| Review state | Derived from the latest review, never stored |
| "Unchanged" for carry-over | Previous quote still in the new text **and** same value; gaps never carry |
| New version during extraction | Accept; extract independently; carry-over base = latest `extracted` version at commit time |
| Review on an old version | 409, history is read-only |
| Retries | Postgres-owned; BullMQ `attempts: 1`, finished jobs removed |
| UI updates | Poll every 2s only while something is queued/extracting |
| Accounts | Seeded from file, sign-up disabled (no open LLM-spend endpoint) |
| Audit | Separate append-only table, written in the action's transaction |
| Debug panel | Prompts and raw responses behind a runtime flag (`DEBUG_PANEL`); when off, the endpoint returns 404 and the UI hides the panel |
| No API key | Worker falls back to a labelled deterministic fake extractor |

## Work items

### Foundation
- ✅ Monorepo skeleton, shared tsconfig, ESLint, Vitest, Turborepo pipeline
- ✅ Docker Compose for local development: Postgres (host 5433), Redis (host 6380, no persistence), API, worker, web
- ✅ Prisma schema + committed migrations; database pinned to UTC
- ✅ Idempotent seed of fixture version 1 (fixture ids) and of user accounts

### Backend
- ✅ API: upload, new version, document, history, progress, review, retry, document types, health
- ✅ Queue contract (`packages/queue`): job id `extract-{versionId}`, options, enqueue, worker factory
- ✅ Core rules (`packages/core`): normalization with offset map, evidence check, value warnings, carry-over, review state, lease timing
- ✅ Extraction (`packages/extraction`): PDF parse, prompt + strict schema, Groq/OpenAI client, fake client, validation
- ✅ Worker: claim, heartbeat with LLM abort, fenced commit with carry-over, failure path, reconciler under advisory lock
- ✅ Debug: extraction attempts endpoint, gated by `DEBUG_PANEL`

### Auth and audit
- ✅ Better Auth in Fastify (`/auth/*`), sessions in Postgres, 401 on all document routes
- ✅ Seeded accounts `user1@lomilabs.ai`, `user2@lomilabs.ai` ([CREDENTIALS.md](../CREDENTIALS.md))
- ✅ Uploader on versions, reviewer on reviews; carried reviews keep the original reviewer
- ✅ Append-only `audit_events` (trigger), worker/reconciler as system actors, `GET /documents/:id/audit`

### Web
- ✅ Next.js App Router with real URLs; `/api` route handler proxies to the API with cookies; `API_URL` read per request
- ✅ shadcn Rhea: sidebar (documents by type, status, pending counts, user menu), overview table
- ✅ Document page: attention-sorted value cards, evidence highlighting, previous-value panel, gaps, warnings, read-only history, Activity timeline, debug panel
- ✅ Dialogs: upload document, upload new version, correct value, confirm retry; toasts
- ✅ Sign-in page, session gate with redirect back, dark mode

### Tests
- ✅ Core (17), extraction on the real PDFs (8), queue contract (3), API base + auth with Better Auth's memory adapter (7)
- ⏳ **Run on a dev machine**: database-backed API tests and the worker integration suite (double run, stale worker fenced out, crash recovery, `FLUSHALL`, failure → retry, malformed JSON, corrupt PDF, carry-over on invoice v2, v2 during v1, audit rows). They need Prisma's engine binaries, which the build sandbox couldn't download.


## Next

- 🔜 Roles (reviewer, uploader, admin), account management screen, password reset by email
- 🔜 OCR for scanned PDFs; chunking for long documents with per-version evidence validation
- 🔜 Keyboard-driven review (j/k/a/c) and a Playwright end-to-end suite
- 🔜 PDFs in object storage with presigned uploads, so the API stops handling file bytes
- 🔜 SSE in place of polling for many concurrent reviewers; paginated document list
- 🔜 Metrics: queue depth, extraction latency, gap/warning/carry-over rates

## Risks and mitigations

| Risk | Mitigation |
|---|---|
| Model quotes text slightly differently | Normalization (whitespace, quotes, dashes, NFKC) before matching; carry-over compares old quote with new **text**, not quote with quote |
| Short quote survives elsewhere and carries a wrong review | Carry-over also requires the same value |
| Worker dies mid-call | Lease + reconciler; LLM timeout (30s) < stale threshold (45s) |
| Stale worker wakes up and writes | Fencing token checked inside the commit transaction |
| Groq ignores strict schema | zod validation; mismatch → `failed` with raw response stored |
| Strangers spending LLM credit | Sign-up disabled; every document route requires a session |
| Prompts leak document text | Debug endpoint and panel behind `DEBUG_PANEL`, off unless enabled |
| Fresh packages rejected by pnpm's release-age policy | Dependencies pinned to versions older than 24h (e.g. better-auth 1.7.28) |
