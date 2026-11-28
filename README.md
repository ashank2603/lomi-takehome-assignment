# Lomi document review

PDFs go in, an LLM extracts the fields for each document type, and a reviewer approves or corrects every value against the exact passage it came from. When a revised PDF arrives, reviews whose evidence did not change carry over; everything else goes back to the reviewer with the previous value beside it.

The assignment brief is in [docs/ASSIGNMENT.md](docs/ASSIGNMENT.md). The plan, with the status of every item, is in [docs/PLAN.md](docs/PLAN.md); the developer guide is [readme-dev.md](readme-dev.md).

## Run it

```sh
cp .env.example .env        # add GROQ_API_KEY (without it the worker falls back to a labelled fake extractor)
docker compose up --build
```

Open **http://localhost:3000** and sign in as `user1@lomilabs.ai` / `lomi@123` (see [CREDENTIALS.md](CREDENTIALS.md)). Compose starts Postgres, Redis, the API (which runs migrations and seeds version 1 of the three fixture documents), the worker and the web app. The seeded documents go `queued → extracting → extracted` within a few seconds.

**What to click first**

1. Open the invoice. All five values are pending: each card shows the value, the quote it came from, and the quote highlighted in the document text on the right. Approve four and correct one (for example the vendor name, with a note).
2. Open the market report. `Median household income` is a gap with a reason: the document does not state it.
3. Back on the list, click **Upload new version** on the invoice and choose `fixtures/documents/invoice-001.v2.pdf`.
4. When v2 finishes extracting, exactly two values need review: **due date** and **total**. Each shows "Previously in v1" with the old value and its review. The other three are **carried over**, including the correction. The version selector still opens v1, read-only, with its reviews.
5. The **Activity** panel lists who uploaded, reviewed and retried, and what the worker did, newest first. Sign out, sign in as `user2`, and upload v2: carried-over values still say "approved by User One".
6. Open **Debug: extraction attempts** at the bottom of a document to see each attempt's prompt, raw model response, outcome and timing. It is on locally and **off by default in production**, where the API refuses `/attempts` (404) and the UI hides the panel. The dev team can opt in on a deployed box with `DEBUG_PANEL=1` (see [readme-dev.md](readme-dev.md#debug-panel)). Prompts and responses are stored in Postgres either way.

**Breaking it on purpose**

```sh
docker compose restart worker                        # mid-extraction: the version is picked up again
docker compose kill worker && docker compose up -d   # same
docker compose exec redis redis-cli FLUSHALL && docker compose restart
```

After any of these, every version ends up `extracted` or visibly `failed` with a Retry button, usually within 45 seconds. Nothing reviewed is lost.

**Developing without Docker**: `pnpm install`, start Postgres and Redis (e.g. `docker compose up postgres redis`), then `pnpm --filter @lomi/db db:migrate` and `pnpm dev`. The API runs on :3001, the UI on :3000 (Next.js dev server, proxying `/api`), and the worker alongside.

```sh
pnpm turbo build typecheck lint test   # the whole pipeline
```

Tests that need Postgres start an embedded Postgres per test file (`@lomi/db/testing`), so `pnpm test` needs no running services.

## Monorepo layout

pnpm workspaces with Turborepo. `build`, `typecheck`, `lint` and `test` all go through `turbo.json`, with `dependsOn: ["^build"]`, so a package is always checked against the built output of what it depends on.

```
apps/
  api/          Fastify HTTP API. Writes uploads and review decisions; never parses a PDF or calls the LLM.
  worker/       BullMQ consumer + Postgres reconciler. The only process that parses PDFs and calls the LLM.
  web/          Next.js (App Router) + shadcn/ui (Rhea) review UI; a route handler proxies /api to Fastify.
                Deployed on Vercel; everything else runs on EC2.
packages/
  core/         Pure domain logic, no I/O: text normalization, evidence check, value warnings,
                carry-over decision, review state and progress, lease timing.
  extraction/   PDF text (unpdf), prompt + JSON schema, the LLM client (Groq/OpenAI) and a fake one,
                and validation of the model's answer against the parsed text (uses core).
  db/           Prisma schema, migrations, client; `@lomi/db/testing` starts an embedded Postgres.
  queue/        The extract-job contract: queue name, job id, options, enqueue, worker factory.
  contracts/    zod request schemas and response types shared by the API and the UI.
  config/       Shared tsconfig.
```

Dependencies only point downward: `api → contracts, db, queue`, `worker → core, db, extraction, queue`, `web → contracts`, `extraction → core`.

Why these boundaries:
- **core is pure**, so the riskiest rules (what counts as verbatim, what counts as unchanged) are unit-tested against the real fixture text without a database or an LLM.
- **queue** exists because producer and consumer must agree on job ids and options. One wrong option there (keeping completed jobs) silently breaks retries.
- **api and worker are separate processes**, so a slow LLM call never blocks HTTP and "kill the worker mid-extraction" is a real scenario.
- **contracts** stops the API and UI types drifting apart.

## Schema

```
documents ──< document_versions ──< extracted_values ──< reviews
                     │                     │                │
                     └──< extraction_attempts   previous_value_id   carried_from_review_id
```

| Table | What it holds |
|---|---|
| `documents` | id (fixture id or uuid), type, title. The current version is the highest `version_number`. |
| `document_versions` | `version_number` (unique per document), `status` (`queued`/`extracting`/`extracted`/`failed`), `pdf_path`, `parsed_text` (written once), `error_message`, `attempt_count`, `attempt_id` (lease/fencing token), `heartbeat_at`. |
| `extraction_attempts` | One row per claim: attempt number, model, prompt, raw response, outcome (`running`/`succeeded`/`failed`/`fenced_out`/`abandoned`), error, timings. |
| `extracted_values` | One row per `(version_id, field_key)`, **insert-only** (a trigger rejects UPDATE). `value` null = gap with `gap_reason`. `evidence` plus `evidence_start/end` offsets into that version's text. `warning` when the value does not appear inside its own quote. `previous_value_id` links to the same field in the version it was compared against. |
| `reviews` | **Append-only.** `approve`, or `correct` with a value and optional note. `reviewer_id` is who decided; `carried_from_review_id` is set when a review was copied forward, and a carried review keeps the **original** reviewer. |
| `audit_events` | **Append-only** (a trigger rejects UPDATE and DELETE). Actor, action, document/version/value, JSON details, time. Written in the **same transaction** as the action it records, so the log cannot disagree with the data. |
| `users`, `sessions`, `accounts`, `verifications` | Better Auth (email + password). `document_versions.uploaded_by_id` links each upload to a user. |

Decisions:
- **A correction is an annotation, not a replacement.** The extracted value is never overwritten. The trusted value is the latest correction, otherwise the extraction. This keeps a record of what the model said versus what a human said, and carry-over compares model outputs across versions without human edits muddying the match.
- **Review state is derived, not stored.** From the latest review: none → `pending`, carried → `carried_over`, otherwise `approved` or `corrected`. A later human review on a carried value appends a row and the state follows. One source of truth.
- **Parsed text is stored per version and never changes**, so evidence validation and the review UI for version N always use version N's text, even after N+1 exists.
- Nothing is deleted. Old versions, their values and their reviews stay queryable (`GET /documents/:id/versions/:n`).

## How extraction is coordinated

**Postgres is the system of record and the durable queue. Redis only delivers work quickly.** A `document_versions` row with `status = 'queued'` *is* the pending job. Everything a user can see (values, reviews, attempt outcomes, errors) lives only in Postgres.

1. **Upload** (`POST /documents`, `POST /documents/:id/versions`): write the PDF to the shared volume, insert the version as `queued`, commit, then enqueue job `extract-{versionId}`. Respond 201 immediately. If Redis is down the upload still succeeds; the reconciler picks the row up.
2. **Claim**: `UPDATE … SET status='extracting', attempt_id=<new uuid>, attempt_count+1 WHERE id=$1 AND status='queued'`. Zero rows means someone else has it or it's finished, so the job is a no-op.
3. **Heartbeat** every 10 s, `WHERE attempt_id = mine`. If that updates zero rows the claim is lost, and the in-flight LLM call is aborted.
4. **Commit** in one transaction, fenced: `UPDATE … SET status='extracted' WHERE status='extracting' AND attempt_id = mine`. Only if that hits one row are the values inserted (`ON CONFLICT DO NOTHING`), carried reviews copied, and the attempt marked succeeded. A worker that lost its lease commits nothing.
5. **Failure** (parse error, LLM error, invalid JSON, schema mismatch) sets `failed` with the error, fenced the same way. `POST /documents/:id/retry` puts it back to `queued`.
6. **Reconciler**, on worker boot and every 15 s, under an advisory lock: an `extracting` row whose heartbeat is older than 45 s goes back to `queued`, or to `failed` after 3 attempts. Every `queued` row is enqueued again. The job id dedupes against jobs Redis still holds.

BullMQ is configured with `attempts: 1` and `removeOnComplete/removeOnFail`, so there is one retry system (Postgres), and re-adding a finished job's id creates a new job instead of being silently ignored.

| Failure | What happens |
|---|---|
| Redis down during upload | 201, row stays `queued`, reconciler enqueues it when Redis is back. |
| `FLUSHALL` | Queued rows are re-enqueued; `extracting` rows go stale and are requeued. Values and reviews are untouched (they were never in Redis). |
| Worker killed mid-extraction | Heartbeat stops → requeued within ~45 s → completes. After 3 lost attempts → `failed`, retryable. |
| Duplicate delivery / two workers / impatient retry | The second claim gets zero rows; the unique key and the fence make a second commit impossible. |
| Stale worker wakes up after its lease was taken | Its heartbeat or commit finds a different `attempt_id`: attempt `fenced_out`, nothing written. |
| LLM or parse error | `failed` with the message and the raw response kept on the attempt; Retry. |
| Postgres down | Uploads and reviews fail loudly (5xx); `/health` reports it. Nothing is half-written, because each state change is one transaction. |

Timings: the LLM timeout (30 s) is shorter than the stale threshold (45 s), so a slow but alive call is never mistaken for a dead worker.

## Extraction and the hallucination defense

The worker parses the PDF with `unpdf` and sends the text to the LLM (Groq, `openai/gpt-oss-120b`, through the OpenAI-compatible API) with a strict JSON schema: for each expected field, `{ found, value, evidence, reason }`. Expected fields come from `fixtures/expected-fields.json`; nothing is hardcoded. The response is still validated with zod, because "strict" is not trusted blindly.

- **Evidence must appear verbatim in that version's parsed text.** If it doesn't, the value is discarded and stored as a gap (`evidence_not_found`), with the rejected quote kept so the reviewer can see why.
  - "Verbatim" means the same characters after undoing differences that PDF extraction and copying introduce without changing meaning: Unicode compatibility forms, curly vs straight quotes, dash variants, invisible characters, and runs of whitespace (line breaks). No case folding, no fuzzy matching: one different digit fails.
- A field the model can't find is a gap with its reason. Never a guess.
- If the quote is verified but the value doesn't appear in it (money and numbers compared by number, dates by parsed date), the value is kept with a warning for the reviewer. That's a plausibility flag, not a gap.

## Carry-over: what "unchanged" means

A field's review carries to the new version when **both** hold:
1. the **previous** version's quote still occurs in the **new** version's text (after normalization), and
2. the new value equals the previous value.

Rule 1 doesn't care where the quote sits, so a new paragraph or a reflowed page doesn't count as a change, while an edited line makes the old quote disappear. It compares the old quote with the new text, not old quote with new quote, so the model citing the same line slightly differently between runs doesn't drop a good review. Rule 2 stops a short quote that happens to survive elsewhere from carrying a review onto a different value.

Changed fields go back to pending with `previous_value_id`, so the UI shows the old value and its review. Gaps never carry (there's no evidence to compare). A field that was unchanged but never reviewed stays pending.

On the fixtures, the revised invoice adds "(REVISED)" and a new paragraph and changes the chair quantity, due date and total. Only `due_date` and `total_amount` come back for review. This is a unit test against the real parsed text (`packages/core`) and an integration test through the worker.

## Authentication and audit trail

Better Auth (email + password) runs **inside the Fastify API**, because the API is where uploads and reviews are written and so where "who did this" must be known. Its tables live in the same Postgres via Prisma. The Next.js app proxies `/api/auth/*` to it, so the browser holds an httpOnly session cookie on a single origin.

- Every document and value route requires a session (401 otherwise); `/health` stays open.
- **Sign-up is disabled.** Accounts come from `fixtures/users.json`, seeded idempotently on API boot (see [CREDENTIALS.md](CREDENTIALS.md)). This also keeps a public deployment from becoming an open LLM-spend endpoint.
- Traceability:
  - each version records its uploader;
  - each review records its reviewer;
  - a carried-over review is still attributed to the person who made the decision, and labelled as carried from vN;
  - the system (seed, worker, reconciler) appears in the trail as itself.
- Audit actions: `document.uploaded`, `version.uploaded`, `value.approved`, `value.corrected` (with the extracted value, the correction and the note), `extraction.retry_requested`, `extraction.succeeded` (fields, gaps, warnings, how many reviews carried over and from which version), `extraction.failed`, `extraction.abandoned`. `GET /documents/:id/audit` returns them; the UI shows them in the Activity panel.

## Open decisions in the brief

| Decision | Choice | Why |
|---|---|---|
| Correction model | Annotation beside the immutable extraction | Audit trail; clean carry-over comparisons |
| New version while the previous is still extracting | Accept it, extract both independently. The new version's carry-over base is the latest version already `extracted` when it commits; if v1 hasn't finished, v2 has no base and everything is pending. | Never drops work or blocks an upload. Rejecting loses the newer document; cancelling wastes work already paid for. Choosing the base at commit time includes every review saved up to then. |
| Reviewing an old version | 409; history is read-only | A decision on v1 after v2 exists would be invisible to the reviewer of v2 |
| UI updates | Polling every 2 s, only while something is `queued`/`extracting` | The only live data is a status that changes a few times per document. A stream would add connection handling and a Redis pub/sub fan-out without making review clearer. |
| Parsed text | Stored per version | Validation and highlighting stay tied to the exact text the model saw |
| PDF storage | Shared Docker volume, path on the version row | Simple for single-host; object storage at scale (below) |
| Retries | Postgres-owned (BullMQ `attempts: 1`), capped at 3 lost attempts | One retry system, visible to the user |
| UI framework | Next.js App Router with shadcn/ui (Rhea style) | Real URLs per document and version; the `/api` route handler keeps the browser same-origin and reads `API_URL` at request time, so one image runs locally and on EC2. Pages are client components: all data is live review state fetched with TanStack Query. |
| LLM | Groq `openai/gpt-oss-120b`, strict JSON schema | Fast and cheap; same client works for OpenAI by changing env |
| Accounts | Seeded from a file, sign-up disabled | Auditability needs real identities; open sign-up on a public link would let anyone spend LLM credit |
| Audit log | Separate append-only table written in the action's transaction | Reviews alone don't capture uploads, retries or worker outcomes; same-transaction writes mean an action and its record never disagree |
| Without an API key | Worker logs a warning and uses a deterministic fake extractor | `docker compose up` always works. Real extraction is the LLM; the fake exists for tests. |

## What's next (not built)

- Roles (reviewer vs. uploader vs. admin), an admin screen to manage accounts, password reset by email.
- OCR for scanned PDFs (they currently fail visibly with "no extractable text").
- Multi-page documents: chunk long text, keep validating evidence per version.
- Keyboard-driven review (j/k/a/c) and a Playwright end-to-end suite. Behavior is covered by unit and integration tests today.
- HTTPS on a domain (Caddy does it automatically once a hostname points at the box).

## At 10,000 documents

- **PDFs to S3** with presigned uploads; the API stops handling file bytes.
- **Workers scale horizontally.** Claims and fencing already make concurrency safe. Add a BullMQ rate limiter matched to the LLM provider's quota, and a concurrency setting per worker.
- **Indexes are already on `(status, heartbeat_at)` and `(document_id, version_number)`.** The reconciler's queued scan would page in batches instead of loading every queued row.
- **Paginate** `GET /documents`; compute progress counts with one aggregate query instead of loading values.
- Move `extraction_attempts` prompts and raw responses to cheaper storage after N days.
- Push status changes over SSE instead of polling once there are many concurrent reviewers.
- Watch queue depth, extraction latency, gap rate, warning rate and carry-over rate. A falling carry-over rate on revised documents is an early sign the prompt or model changed behavior.
- Managed Postgres and Redis; the API and worker as separate services.

## Deploy: web on Vercel, backend on EC2

```
Browser ──HTTPS──▶ Vercel (Next.js) ──/api proxy, HTTPS + proxy secret──▶ EC2: Caddy ──▶ API ──▶ Postgres
                                                                                     └──▶ Redis ◀── worker ──▶ Groq
```

- **Vercel** hosts `apps/web`. The browser only ever talks to the Vercel origin; the `/api/*` route handler forwards to the API server-side, with cookies, so sessions live on the Vercel domain.
- **EC2** (one t3.small, Ubuntu 24.04, Elastic IP) runs the API, worker, Postgres and Redis with the same compose file as local, plus `docker-compose.prod.yml`. Caddy is the only public entry point:
  - it serves HTTPS for `<ip>.sslip.io` with an automatic Let's Encrypt certificate, so no domain is needed;
  - it forwards to the API only requests carrying `PROXY_SECRET`, which only Vercel's proxy knows; everything else gets 403, apart from `/health`.
  - Postgres and Redis are not published. SSH is limited to your IP.
- Better Auth's `BETTER_AUTH_URL` is the **Vercel** URL, because that's the origin the browser sends.

```sh
# 1. Backend
cd infra/terraform && terraform init && terraform apply -var ssh_cidr=$(curl -s ifconfig.me)/32
cd ../.. && deploy/push.sh <public_ip> https://<your-app>.vercel.app   # needs GROQ_API_KEY in .env
# push.sh prints API_URL and PROXY_SECRET for step 2

# 2. Web (Vercel project, Root Directory: apps/web — see readme-dev.md)
#    env: API_URL, PROXY_SECRET, ENABLE_EXPERIMENTAL_COREPACK=1 → deploy
```

The Vercel URL has to be known before the backend deploy, because auth checks the browser's origin against it. Create the Vercel project first (its URL is fixed when you create it), then deploy the backend, then set the env vars and redeploy the web app. Vercel limits a function's request body to 4.5 MB, so uploads through the deployed app are capped there (the fixtures are a few KB).
