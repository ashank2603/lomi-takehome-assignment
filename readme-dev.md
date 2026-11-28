# Developer guide

A practical map of the codebase for people working in it. For the *why* (architecture, schema decisions, failure handling, open decisions) read [README.md](README.md) first. The original brief is in [docs/ASSIGNMENT.md](docs/ASSIGNMENT.md); the plan and what's left is in [docs/PLAN.md](docs/PLAN.md).

## Requirements

- Node.js 22+
- pnpm 12.23.0 (pinned in `packageManager`): `corepack enable && corepack prepare pnpm@12.23.0 --activate`
- Docker with Compose v2.24+ (the prod overlay uses `!reset`)

## Setup

```sh
pnpm install
cp .env.example .env     # add GROQ_API_KEY; leave it empty to use the fake extractor
```

Sign in with an account from [CREDENTIALS.md](CREDENTIALS.md) (`user1@lomilabs.ai` / `lomi@123`). Sign-up is disabled; add accounts to `fixtures/users.json` and restart the API.

`pnpm-workspace.yaml` lists which packages may run install scripts (`allowBuilds`). pnpm 12 fails the install on any unlisted one. If you add a dependency with a postinstall step, add it there as `true`, or as `false` if it's optional (as with `msgpackr-extract`).

## Running

**Everything in Docker** (closest to production):

```sh
docker compose up --build
```

| Service | Host port | Notes |
|---|---|---|
| web | 3000 | Next.js UI + `/api` proxy route |
| api | 3001 | Fastify. Runs migrations and seeds fixtures on boot |
| postgres | **5433** | `psql postgres://lomi:lomi@localhost:5433/lomi` |
| redis | **6380** | `redis-cli -p 6380` |
| worker | — | no port |

Postgres and Redis use non-default host ports so they don't clash with local installs. Inside Compose, services use `postgres:5432` and `redis:6379`.

**Apps on the host, stores in Docker** (fast reload):

```sh
docker compose up -d postgres redis
pnpm --filter @lomi/db db:migrate                     # uses DATABASE_URL from .env
pnpm --filter @lomi/api dev                           # :3001, seeds on boot
pnpm --filter @lomi/worker dev
pnpm --filter @lomi/web dev                           # :3000, Next proxies /api → API_URL (default :3001)
```

The apps read `process.env`; export the `.env` values in your shell (or use `dotenv`) when running them outside Compose. `SEED_FIXTURES=0` skips the seed.

## Scripts

All of these run through Turborepo from the root, or per package with `pnpm --filter <name> <script>`.

| Script | What it does |
|---|---|
| `pnpm build` | `tsc` per package; `@lomi/db` runs `prisma generate` first; `@lomi/web` runs `next build` |
| `pnpm typecheck` | `tsc --noEmit` against built dependencies |
| `pnpm lint` | ESLint (root `eslint.config.js`) on each package's `src/` |
| `pnpm test` | Vitest. Packages that need Postgres start an embedded one; no services required |
| `pnpm dev` | All dev servers |

Run everything before pushing: `pnpm turbo build typecheck lint test`.

## Where things live

### `packages/core`: pure rules, no I/O
| File | Contents |
|---|---|
| `normalize.ts` | `normalizeWithMap`: the definition of "verbatim", with an index map back to the raw text |
| `evidence.ts` | `validateEvidence` (quote must be in the text; returns raw offsets), `valueWarning` (money/number/date-aware plausibility), `parseDate`, `parseNumber` |
| `carry-over.ts` | `decideCarryOver`: old quote present in new text **and** same value → carry the latest review |
| `review-state.ts` | `deriveReviewState`, `trustedValue`, `computeProgress` |
| `reconcile.ts` | `extractionTiming` (heartbeat 10s, stale 45s, LLM timeout 30s, reconcile 15s, 3 attempts), `decideStaleExtraction` |
| `test-fixtures.ts` | Parsed text of invoice v1/v2, used by the carry-over acceptance test |

### `packages/extraction`: PDF and LLM
| File | Contents |
|---|---|
| `pdf.ts` | `parsePdfText` (unpdf). Fails on PDFs with no text layer |
| `fields.ts` | `loadFieldSpecs` reads `fixtures/expected-fields.json` |
| `prompt.ts` | Prompt rules, strict JSON schema (every property required, nullable via type arrays), zod output schema |
| `client.ts` | `OpenAICompatibleClient` (Groq or OpenAI), `LlmResponseError` (keeps prompt + raw text) |
| `fake-client.ts` | Deterministic label-pattern extractor; options to fail, hallucinate, return garbage, or delay |
| `validate.ts` | `validateExtraction`: model output → values/gaps/warnings with offsets |
| `env.ts` | `createLlmClientFromEnv`: picks the client from `LLM_PROVIDER`; missing key → fake + warning |

### `packages/db`
- `prisma/schema.prisma` and `prisma/migrations/`. Migrations are committed SQL; `extracted_values` has a trigger that rejects UPDATE.
- `src/index.ts`: `createPrismaClient`.
- `src/testing.ts`: `startTestDatabase()` for tests (embedded Postgres on a free port, migrations applied).

### `packages/queue`
The only place that calls `queue.add`. Job id `extract-{versionId}` (BullMQ rejects `:`), `attempts: 1`, `removeOnComplete/removeOnFail: true`. Also has `createExtractWorker`, `isQueueReachable`, and `recordingEnqueuer` for tests.

### `packages/contracts`
zod request schemas and response types. Change a response shape here first, then fix the API and the UI until both typecheck.

### `apps/api`
| File | Contents |
|---|---|
| `src/index.ts` | Wiring: Prisma, BullMQ enqueuer, seed, health checks |
| `src/app.ts` | `buildApp()`: injectable store, enqueuer, dependency checks (tests use `app.inject`) |
| `src/routes/documents.ts` | All document/value routes, multipart parsing, PDF magic-byte check |
| `src/postgres-store.ts` | Reads and writes for the API: uploads, version numbering, 409 rules, review writes, view mapping |
| `src/seed.ts` | Idempotent seed of fixture v1 |
| `src/auth.ts` | Better Auth config (email + password, sign-up disabled, base path `/auth`), session → `Actor`, user seeding from `fixtures/users.json` |
| `src/actor.ts` | `Actor` passed to every write; the store writes an audit row in the same transaction |

### `apps/worker`
| File | Contents |
|---|---|
| `src/extract-version.ts` | One attempt: claim → heartbeat → parse → LLM → validate → fenced commit with carry-over; failure path |
| `src/reconcile.ts` | Stale leases → queued/failed; re-enqueue queued rows |
| `src/index.ts` | BullMQ worker, reconcile loop, shutdown |

### `apps/web`
Next.js 16 (App Router, Turbopack) with shadcn/ui in the **Rhea** style on Base UI (`components.json`, style `base-rhea`), Tailwind v4, lucide icons. Generated primitives live in `src/components/ui/`; add more with `pnpm dlx shadcn@latest add <name>` from `apps/web`. Base UI composes with a `render` prop where Radix uses `asChild`, e.g. `<DialogTrigger render={<Button />} />`.

| File | Contents |
|---|---|
| `src/app/layout.tsx`, `src/app/providers.tsx` | Root layout; client providers (TanStack Query, tooltips, toasts) and the sidebar shell |
| `src/app/page.tsx` | `/`: review queue |
| `src/app/documents/[id]/page.tsx`, `.../v/[n]/page.tsx` | Current version and read-only history |
| `src/app/api/[...path]/route.ts` | Same-origin proxy to Fastify (incl. `/api/auth/*`); forwards cookies both ways; reads `API_URL` per request |
| `src/app/sign-in/page.tsx`, `src/lib/auth-client.ts` | Sign-in form and the Better Auth React client; `providers.tsx` gates every other page on a session |
| `src/Activity.tsx` | Per-document audit timeline |
| `src/AppSidebar.tsx` | Documents grouped by type, status icons, pending counts, upload button |
| `src/Overview.tsx` | Stats and the documents table |
| `src/DocumentDetail.tsx` | Detail page, version picker, summary, attempts debug panel |
| `src/ValueCard.tsx` | One value: quote, approve, correct, previous value |
| `src/dialogs.tsx` | Upload document, upload new version, correct value, retry confirmation |
| `src/DocumentText.tsx` | Parsed text with evidence highlights |
| `src/status.tsx` | Status and attention badges and colors |
| `src/api.ts`, `src/documents.ts`, `src/format.ts`, `src/route.ts` | Fetchers and polling, shared list query, labels and ordering, URL helpers |

## Request flow in one paragraph

`POST /documents` writes the PDF to `PDF_STORAGE_DIR`, inserts a `queued` version, then enqueues `extract-{versionId}`. The worker claims it with a fresh `attempt_id`, stores `parsed_text` once, calls the LLM, validates every quote against that text, and commits values plus carried reviews in one transaction. That transaction only succeeds if `attempt_id` is still its own. The UI polls while anything is `queued` or `extracting`. Reviews are appended with `POST /values/:id/review`.

## Tests

| Where | Needs | Covers |
|---|---|---|
| `packages/core/src/core.test.ts` | nothing | normalization, evidence, warnings, carry-over (incl. fixture acceptance), review state, stale decisions |
| `packages/extraction/src/extraction.test.ts` | nothing | real PDF parsing, gaps, hallucinated quotes, schema, client selection |
| `packages/queue/src/index.test.ts` | nothing | job id and options contract |
| `apps/api/src/*.test.ts` | embedded Postgres (except `auth.test.ts`) | routes, 409 rules, enqueue behavior, insert-only values, seed, uploader/reviewer recorded, audit rows, append-only audit |
| `apps/api/src/auth.test.ts` | nothing (Better Auth memory adapter) | sign-in through the Fastify bridge, session → actor, 401, sign-out, wrong password, sign-up refused, idempotent user seed |
| `apps/worker/src/worker.test.ts` | embedded Postgres | double run, stale worker fenced out, crash recovery, flush recovery, failure → retry, malformed JSON, corrupt PDF, carry-over on invoice v2, v2 during v1 |

Run one file: `pnpm --filter @lomi/worker exec vitest run src/worker.test.ts`.

Worker tests use `FakeLlmClient`, so they never call a real LLM. To try the real model, set `GROQ_API_KEY` and upload through the UI.

## Common tasks

**Add a document type.** Add its fields to `fixtures/expected-fields.json` (types: `string`, `date`, `money`, `number`, `percent`). The API's type list, the upload form, the prompt and the JSON schema all read from it. Optionally add patterns to `fake-client.ts` so offline runs extract something.

**Change the schema.** Edit `schema.prisma`, then `pnpm --filter @lomi/db exec prisma migrate dev --name <change>` against the Compose Postgres. Commit the generated SQL. Values and reviews are insert-only by design; don't add update paths.

**Change timings.** All lease and retry numbers are in `packages/core/src/reconcile.ts`. Keep the LLM timeout below the stale threshold.

**Switch LLM provider.** `.env`: `LLM_PROVIDER=openai`, `OPENAI_API_KEY`, `LLM_MODEL=gpt-4o-mini`. `fake` forces the fake extractor.

## Debugging

- **A document stuck in `extracting`?** It shouldn't stay there more than about 45s after its worker dies. Check `docker compose logs worker` for `reconciled stale extractions`.
- **Why did a field become a gap?** Open "Debug: extraction attempts" on the document. It shows the exact prompt and raw model JSON. `evidence_not_found` means the model's quote isn't in the parsed text.
- **Queue state:** `redis-cli -p 6380 keys 'bull:extraction:*'`. An empty Redis is fine; the reconciler rebuilds it from Postgres.
- **Database:** `select status, attempt_count, error_message from document_versions;` and `select outcome, error_message from extraction_attempts order by created_at desc;`

## Debug panel

The **Debug: extraction attempts** panel at the bottom of each document shows every extraction attempt: the exact prompt, the raw model response, outcome, error and timing. It's the quickest way to see why a field became a gap or why an extraction failed.

| Where | Default | Controlled by |
|---|---|---|
| Local `docker compose up` / `pnpm dev` | **on** | `DEBUG_PANEL` (unset = on unless `NODE_ENV=production`) |
| Production (`docker-compose.prod.yml`) | **off** | `DEBUG_PANEL=1` opts in |

**Turning it on for a deployed box** (e.g. to look at a real extraction):

```sh
ssh ubuntu@<ip>
cd ~/app && echo DEBUG_PANEL=1 >> .env
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d api   # restart the API only
```

Note that `deploy/push.sh` rewrites the box's `.env` from your local one, so a redeploy turns it off again. To keep it on across deploys, add `DEBUG_PANEL=1` to your local `.env` before running `deploy/push.sh`. Remove the line and restart the API to turn it off again. Leave it off on anything that real users can sign in to, because prompts contain full document text.

How it works: the API reads `DEBUG_PANEL` at startup. When it's off, `GET /documents/:id/versions/:n/attempts` returns 404, and the UI (which reads `GET /config`) doesn't render the panel. Nothing is rebuilt, and attempts are always stored in Postgres, so you can also query `extraction_attempts` directly:

```sql
select attempt_number, outcome, error_message, model, created_at
from extraction_attempts where version_id = '<version uuid>' order by attempt_number;
```

## Auth notes

- The API mounts Better Auth at `/auth/*` with a raw-body parser; the web proxy maps `/api/auth/*` to it and forwards `cookie`/`set-cookie`, `origin` and `user-agent`.
- `BETTER_AUTH_URL` must be the origin the browser uses (the web app), or Better Auth rejects the request's `Origin`. Extra origins go in `TRUSTED_ORIGINS` (comma-separated).
- Without `auth`, `buildApp()` runs every request as an anonymous actor. Unit tests rely on this; production always passes `auth`.
- Clearing test data: `TRUNCATE ... audit_events` works (TRUNCATE skips row triggers); `DELETE`/`UPDATE` are rejected on purpose.

## Gotchas

- Timestamps are `TIMESTAMP` without a time zone; a migration pins the database to UTC. Do time comparisons in SQL (`now() - heartbeat_at`), not against JS clocks.
- `prisma generate` downloads engine binaries; a sandbox without network to `binaries.prisma.sh` can't build `@lomi/db`.
- Next caches builds in `apps/web/.next/`; delete it if a build behaves oddly.

## Deploy

Production is split: **Vercel** runs `apps/web`, **EC2** runs the API, worker, Postgres, Redis and Caddy. See "Deploy" in the README for the picture and the reasoning.

### Order matters

Better Auth checks the browser's `Origin` against `BETTER_AUTH_URL` (the Vercel URL), so the backend needs to know the Vercel URL, and Vercel needs the backend's URL and secret:

1. **Create the Vercel project** (Add New → Project → import the repo):
   - Root Directory: `apps/web`; Framework: Next.js. `apps/web/vercel.json` runs install and build from the repo root (`pnpm turbo build --filter=@lomi/web`), so `@lomi/contracts` is built first.
   - Env var `ENABLE_EXPERIMENTAL_COREPACK=1`, so Vercel uses the pnpm version pinned in `packageManager`.
   - The first deploy works, but sign-in will fail until step 3. Note the production URL, e.g. `https://lomi-review.vercel.app`.
2. **Deploy the backend:** `terraform apply` (see README), then `deploy/push.sh <ip> https://lomi-review.vercel.app`. It:
   - generates `BETTER_AUTH_SECRET` and `PROXY_SECRET` once and keeps them on the box (`~/app/.env.secret`), so redeploys don't log anyone out;
   - sets `BETTER_AUTH_URL` to the Vercel URL and `API_DOMAIN` to `<ip-with-dashes>.sslip.io`;
   - starts the backend without the `web` service (the prod overlay puts it behind a profile);
   - prints `API_URL` and `PROXY_SECRET`.
3. **Set Vercel env vars** (Production): `API_URL=https://<ip-with-dashes>.sslip.io`, `PROXY_SECRET=<printed>`. Redeploy the web app.
4. Check `https://<ip-with-dashes>.sslip.io/health` (open), the same host's `/documents` (403 without the secret), and sign in on the Vercel URL.

### Notes

- **Preview deployments** have their own URLs. To sign in on one, add it to `TRUSTED_ORIGINS` (comma-separated) in your `.env` and redeploy the backend.
- **The first HTTPS request** after a fresh box can take a few seconds while Caddy obtains the certificate. Ports 80 and 443 must be open (Terraform does this).
- **Rotating `PROXY_SECRET`**: delete its line from `~/app/.env.secret`, rerun `push.sh`, update Vercel.
- **Upload size**: Vercel caps a function's request body at 4.5 MB; the API allows 10 MB. Raise it by uploading straight to S3 with presigned URLs (README, "At 10,000 documents").
- **Run the web app on EC2 instead** (no Vercel): `docker compose -f docker-compose.yml -f docker-compose.prod.yml --profile web-on-ec2 up -d`, then point Caddy at `web:3000` for a second hostname.
