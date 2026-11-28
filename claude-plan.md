# PLAN.md — Lomi Labs Take-Home: PDF → LLM Extraction → Human Review

> **For the coding agent:** This is the build plan. Work **phase by phase, in order**. At the end of each phase: run `pnpm turbo build lint typecheck test`, fix failures, and make a git commit with a clear message. Don't start a phase until the previous one is green. When a decision below says **DECIDED**, implement it that way; don't re-litigate it. When something isn't covered, pick the simplest option that keeps the invariants in §2 true, and add a line to `docs/DECISIONS.md`.
>
> **Deadline: Sat 28 Nov 2026, 23:59 UTC.** **Full scope: every feature in this plan gets built, nothing is cut.** That includes text highlighting, the version-history selector, the extraction-runs debug view, the value/evidence plausibility warning, Playwright E2E tests and a live deployment. Phases are still ordered by risk, so the graded invariants are solid before the UI work starts.

---

## 0. Before writing code (15 min)

1. Read `fixtures/documents.json` and `fixtures/expected-fields.json`. Note the exact document ids, types, version numbers and file names, and the field keys per type. **Don't hardcode anything that's in these files.** Read them at seed time and at prompt-build time.
2. Pull the text out of all four PDFs once (quick script) and diff invoice v1 against v2. Confirm which **two fields** change and how the surrounding text moves. This is the acceptance test for carry-over (§6).
3. Create `docs/DECISIONS.md` and keep adding to it as you go. It feeds the README.

---

## 1. Architecture at a glance

```
              ┌──────────────┐   HTTP    ┌──────────────┐
  Browser ──▶ │  apps/web    │ ────────▶ │  apps/api    │──┐
              │ Vite + React │  (poll)   │  Fastify     │  │ insert version (status=queued)
              └──────────────┘           └──────┬───────┘  │ then enqueue job
                                                │          ▼
                                         ┌──────▼──────┐  ┌───────────┐
                                         │  Postgres   │  │  Redis    │
                                         │ (truth)     │  │ (BullMQ)  │
                                         └──────▲──────┘  └─────┬─────┘
                                                │               │
                                         ┌──────┴───────────────▼─────┐
                                         │ apps/worker                │
                                         │  • BullMQ consumer         │
                                         │  • Reconciler (startup +   │
                                         │    every 15s) re-enqueues   │
                                         │    from Postgres            │
                                         └────────────────────────────┘
```

**Core principle (DECIDED):** Postgres is the system of record *and* the source of pending work. A `document_versions` row with `status='queued'` is the durable job. Redis/BullMQ only delivers it quickly. If Redis loses everything, the reconciler rebuilds the queue from Postgres. Nothing a user can see is ever stored only in Redis.

---

## 2. Invariants (these are the graded behaviors; every phase must preserve them)

| # | Invariant | Mechanism |
|---|-----------|-----------|
| I1 | Upload never waits for the LLM | API only inserts rows + enqueues; parsing and LLM calls happen in the worker |
| I2 | Restart/kill mid-extraction → completes or visibly retryable | Lease (`lease_expires_at`) + heartbeat; reconciler resets expired leases to `queued`; after `MAX_ATTEMPTS` → `failed` |
| I3 | Same version extracted twice → no duplicate values | `UNIQUE(version_id, field_key)` + **fencing token**: values commit in one tx gated on `UPDATE … WHERE id=$v AND status='extracting' AND run_id=$myRun` |
| I4 | Failure is a state | Every error path ends in `status='failed'`, `error_message` set, run row recorded; `POST /documents/:id/retry` |
| I5 | `FLUSHALL` + restart loses nothing | All values/reviews/runs live in Postgres; reconciler re-enqueues `queued` rows and expired `extracting` rows |
| I6 | Evidence must appear verbatim in *that version's* parsed text, otherwise gap | `validateEvidence(parsedText, quote)` in `packages/core`; failed → `value=null, gap_reason='evidence_not_found'` |
| I7 | Unfound field → gap with reason, never a guess | LLM schema allows `{found:false, reason}`; stored as gap |
| I8 | Version N review/validation always uses version N's text | `parsed_text` stored per version, immutable |
| I9 | Nothing old is deleted | Values and reviews are append-only; versions never deleted |

---

## 3. Monorepo layout (DECIDED)

pnpm workspaces + Turborepo.

```
.
├── apps/
│   ├── api/          # Fastify HTTP API. Thin: validation, routing, calls into packages
│   ├── worker/       # BullMQ consumer + reconciler loop
│   ├── web/          # Vite + React + TanStack Query review UI
│   └── e2e/          # Playwright end-to-end tests against the compose stack
├── packages/
│   ├── core/         # PURE domain logic, zero I/O: text normalization, evidence
│   │                 #   validation, carry-over matcher, status/progress derivation.
│   │                 #   Most heavily unit-tested package.
│   ├── db/           # Drizzle schema, migrations, repositories, seed script
│   ├── extraction/   # PDF → text (unpdf), prompt builder, LLM client interface
│   │                 #   (AnthropicClient + FakeClient), response schema (zod)
│   ├── queue/        # BullMQ queue/connection factory, job names, enqueue helper
│   │                 #   (shared by api + worker so the job contract lives in one place)
│   ├── contracts/    # zod schemas + inferred TS types for the HTTP API (shared by api + web)
│   └── config/       # shared tsconfig base, eslint config, vitest preset
├── fixtures/         # provided, untouched
├── docker/           # Dockerfiles (one multi-stage Dockerfile with targets is fine)
├── docker-compose.yml
├── turbo.json
├── pnpm-workspace.yaml
└── README.md
```

**Why these boundaries (put in README):** `core` is pure so the riskiest logic (evidence validation, carry-over) is testable without Postgres or the LLM. `contracts` stops the API and UI types drifting apart. `queue` exists because both producer (api) and consumer (worker) must agree on job names, ids and payloads. api and worker are separate processes so a stuck LLM call can't block HTTP, and so "kill the worker mid-extraction" is a real scenario.

### turbo.json (must actually do something)

```jsonc
{
  "$schema": "https://turbo.build/schema.json",
  "tasks": {
    "build":      { "dependsOn": ["^build"], "outputs": ["dist/**"] },
    "typecheck":  { "dependsOn": ["^build"] },
    "lint":       { "dependsOn": ["^build"] },
    "test":       { "dependsOn": ["^build"], "outputs": ["coverage/**"] },
    "test:integration": { "dependsOn": ["^build"], "cache": false },
    "dev":        { "cache": false, "persistent": true }
  }
}
```

Every package has `build`, `lint`, `typecheck` and `test` scripts. `test` = unit tests (no infra). `test:integration` needs Postgres + Redis (see §9).

**Stack choices (DECIDED):** Node 22, TypeScript strict, Fastify 5, Drizzle ORM + drizzle-kit migrations, BullMQ, `unpdf` for PDF text, `@anthropic-ai/sdk` with tool-use structured output, zod, Vitest, Vite + React + TanStack Query, Tailwind for minimal styling.

---

## 4. Schema (DECIDED)

```sql
-- enums
version_status: 'queued' | 'extracting' | 'extracted' | 'failed' | 'superseded'
review_action:  'approve' | 'correct'
review_origin:  'human' | 'carried_over'

documents
  id               uuid pk
  external_id      text unique          -- id from documents.json (seed idempotency)
  type             text                 -- 'invoice' | 'lease' | ... (validated against expected-fields)
  title            text
  current_version_id uuid null fk → document_versions   -- latest uploaded version
  created_at       timestamptz

document_versions
  id               uuid pk
  document_id      uuid fk
  version_number   int                  -- UNIQUE(document_id, version_number)
  file_bytes       bytea                -- tiny PDFs; at scale → S3 (README §10k)
  file_sha256      text
  parsed_text      text null            -- set by worker; IMMUTABLE once set
  status           version_status
  error_message    text null
  attempts         int default 0
  run_id           uuid null            -- fencing token of the current lease holder
  lease_expires_at timestamptz null
  base_version_id  uuid null            -- version used for carry-over (set at commit)
  created_at, updated_at, extracted_at

extraction_runs                         -- one row per attempt, for debugging (prompt + raw response)
  id (= run_id)    uuid pk
  version_id       uuid fk
  attempt          int
  model            text
  prompt           text
  raw_response     jsonb null
  outcome          'running' | 'succeeded' | 'failed' | 'abandoned' | 'fenced_out'
  error_message    text null
  started_at, finished_at

extracted_values                        -- IMMUTABLE once written
  id               uuid pk
  version_id       uuid fk
  field_key        text                 -- UNIQUE(version_id, field_key)  ← idempotency (I3)
  value            text null            -- null = gap
  evidence         text null            -- exact quote as found in parsed_text
  evidence_start   int null             -- char offsets into parsed_text (for highlighting)
  evidence_end     int null
  gap_reason       text null            -- 'not_found_by_model: …' | 'evidence_not_found' | …
  previous_value_id uuid null fk → extracted_values   -- same field in base version
  change_kind      'new' | 'unchanged' | 'changed' | null   -- null for v1
  created_at

reviews                                 -- APPEND-ONLY; latest row per value = current review
  id               uuid pk
  value_id         uuid fk
  action           review_action
  corrected_value  text null            -- required when action='correct'
  note             text null
  origin           review_origin
  carried_from_review_id uuid null fk → reviews
  created_at
```

**Correction model (DECIDED): annotation, not replacement.** `extracted_values` is never mutated; a correction is a `reviews` row with `corrected_value`. Effective value = `latest_review.corrected_value ?? value`. Why: auditability (we always know what the model said vs. what the human said), and carry-over can compare *model outputs* across versions without human edits muddying the match. API and UI both show "Extracted: X → Corrected: Y".

**Derived per-value review state** (computed in `core`, not stored):
- no review → `pending`
- latest review origin `carried_over` → `carried_over` (UI also shows the underlying approve/correct)
- latest review `approve` → `approved`; `correct` → `corrected`

Progress endpoint counts these four buckets for the **current version**. (A carried-over value that the reviewer then re-reviews moves to approved/corrected.)

**Gaps are reviewable:** approve = "confirmed missing", correct = the reviewer supplies the value (evidence stays null and the UI says so).

---

## 5. Extraction pipeline (worker)

### 5.1 Job lifecycle

**Enqueue (api)** — `POST /documents` and `POST /documents/:id/versions`:
1. In one transaction: insert/lookup document, insert version (`status='queued'`), set `current_version_id`, and apply the supersede rule (§5.4).
2. After commit: `queue.add('extract', {versionId}, {jobId: versionId + ':' + attempts})`. If `add` throws, **still return 201**. The row is `queued` and the reconciler will pick it up. Log a warning.
3. Respond with the version + status. Target: <100 ms.

**Claim (worker)**: when a job is received:
```sql
UPDATE document_versions
SET status='extracting', attempts=attempts+1, run_id=$newRun,
    lease_expires_at=now()+interval '90 seconds'
WHERE id=$v AND status='queued'
RETURNING *;
```
No row → someone else has it, or it's already done → ack the job as a no-op. Insert an `extraction_runs` row. Heartbeat every 20 s extends the lease (`WHERE run_id=$myRun`).

**Do the work:** load bytes → parse text (if `parsed_text` is null, store it; otherwise reuse it) → build prompt → call LLM (timeout 60 s) → validate → compute carry-over against the base version.

**Commit (single transaction, fenced):**
```sql
UPDATE document_versions SET status='extracted', extracted_at=now(), base_version_id=$b,
       run_id=NULL, lease_expires_at=NULL
WHERE id=$v AND status='extracting' AND run_id=$myRun;   -- 0 rows ⇒ fenced out ⇒ ROLLBACK
INSERT INTO extracted_values … ON CONFLICT (version_id, field_key) DO NOTHING;
INSERT INTO reviews (carried-over rows) …;
UPDATE extraction_runs SET outcome='succeeded', raw_response=…, finished_at=now();
```
If the fence fails, roll back and mark the run `fenced_out`. That is how a zombie worker that wakes up after its lease expired can never write duplicates (I3).

**Failure path:** any thrown error (parse, LLM, schema) → a fenced update sets `status='failed'` and `error_message`, run `outcome='failed'`. Throw `UnrecoverableError` to BullMQ so it doesn't do its own retries. **Retries are owned by Postgres state, not BullMQ** (one retry system, not two). Transient LLM errors (429/5xx) get up to 2 in-process retries with backoff before failing.

### 5.2 Reconciler (worker, on startup + every 15 s)

```
1. Expired leases:  UPDATE … SET status = CASE WHEN attempts >= MAX_ATTEMPTS(3) THEN 'failed' ELSE 'queued' END,
                    error_message = 'worker lost lease (crash/restart)', run_id=NULL
                    WHERE status='extracting' AND lease_expires_at < now();
                    mark the matching runs 'abandoned'.
2. Re-enqueue:      for each version WHERE status='queued' AND updated_at < now()-5s:
                       queue.add('extract', {versionId}, {jobId: `${id}:${attempts}`})   -- jobId dedupes
```
This covers: Redis `FLUSHALL` (queued rows get re-enqueued, extracting rows expire and requeue), a lost enqueue after commit, and a worker killed mid-job. Use `removeOnComplete/removeOnFail: true` so jobIds don't block re-adds. Use a Postgres advisory lock so only one reconciler runs if the worker is scaled.

### 5.3 Retry

`POST /documents/:id/retry` → for the current version, `status='failed'` → `'queued'`, reset `attempts=0`, enqueue. 409 if it isn't failed.

### 5.4 New version while the previous one is still extracting (DECIDED: **supersede**)

- Uploading v(N+1) while vN is `queued`/`extracting` marks vN `superseded` in the same tx. A running worker on vN is then **fenced out** at commit (its WHERE `status='extracting'` fails). No values are written for vN; its run is recorded as `fenced_out`/superseded.
- Carry-over base for v(N+1) = **the latest version with `status='extracted'`** that is older than it (so v3 carries from v1 if v2 never finished). The base is chosen **at commit time**, so reviews made on the base while v(N+1) was extracting are included.
- Why not reject? A user who uploaded a correction shouldn't have to wait. Why not queue both? Spending LLM calls on a version nobody will review adds nothing, and it complicates "which base?".
- Reviews on a non-current version: `POST /values/:id/review` returns **409** if the value's version isn't the document's current version. History is read-only. Document this.

### 5.5 Prompt & LLM output

- Build the prompt from `expected-fields.json` for the doc type: field key, description and type if provided.
- Use the Anthropic Messages API with **tool use forcing a single tool** (`record_extraction`) whose input schema is:
  ```ts
  { fields: Array<{ field_key: string;
                    found: boolean;
                    value: string | null;        // normalized string form
                    evidence: string | null;     // EXACT contiguous substring of the document
                    reason: string | null }> }   // required when found=false
  ```
- Prompt rules: copy evidence **character-for-character** from the document; include enough context to be unique (the whole line incl. the label, e.g. `Total Due: $4,250.00`, not just `$4,250.00`); never infer or compute values; if it's absent → `found:false` with a reason.
- Model from env `LLM_MODEL` (default a current Sonnet-class model; Haiku-class is fine for cost). `temperature: 0`.
- Store the full prompt and raw response on `extraction_runs`.
- **FakeLLMClient** (`LLM_PROVIDER=fake`): deterministic, built from the parsed text with regex/labels per fixture. Used in tests, and as a fallback so `docker compose up` works without an API key. The README must say clearly that real extraction uses Anthropic and the fake exists for tests/offline only.
- Zod-validate the tool input. Unknown field keys get dropped, missing expected keys become gaps (`reason: 'model_omitted_field'`), and an invalid schema is a failure (I4).

### 5.6 Evidence validation (`packages/core`) (I6)

```ts
normalize(s): NFKC → unify quotes (‘’“” → '") and dashes (–— → -) → remove soft hyphens/zero-width chars
              → collapse all whitespace runs to a single space → trim
validateEvidence(parsedText, evidence) → { ok: true, start, end } | { ok: false }
```
- Match on **normalized** strings, but map offsets back to the raw `parsed_text` (build an index map during normalization) so the UI can highlight the exact span.
- **Defensible definition of "verbatim":** identical character sequence modulo whitespace and typographic glyph variants introduced by PDF text extraction. No case-folding, no fuzzy matching. Document this in the README.
- Reject empty evidence or evidence < 3 chars → gap (`evidence_too_short`).
- **Plausibility warning:** if evidence is ok but `value` doesn't plausibly appear in the evidence (normalized value isn't a substring of the normalized evidence; for numbers/money compare digits after stripping currency symbols, commas and trailing `.00`; for dates compare parsed ISO dates), keep the value but store `warning = 'value_not_in_evidence'` (add a nullable `warning text` column to `extracted_values`). The UI shows an amber "check this" badge, and the progress summary counts warnings. Unit-test it.

---

## 6. Carry-over algorithm (`packages/core`, pure function)

```ts
matchCarryOver(
  prev: { valuesByKey, latestReviewByValueId, parsedText },
  next: { valuesByKey (validated), parsedText }
) → per field: { change_kind, previous_value_id, carryReview?: Review }
```

**"Unchanged" (DECIDED):** for field `k`, a previous value P and new value N are unchanged iff:
1. `normalize(N.value) === normalize(P.value)` (both null counts as equal for gaps), **and**
2. P's evidence (normalized) **still appears in the new version's normalized text**, **and**
3. N's evidence (normalized) **appears in the previous version's normalized text**.

Why this shape:
- **Position-independent.** Offsets and line positions are never compared, so text moving around (lines inserted above, page reflow) doesn't count as a change.
- **Robust to the LLM quoting differently between runs.** We don't require `P.evidence === N.evidence`, only that each version's quote exists in the other version's text. If the model quotes `Total: $500` once and `Total Due: $500` the next time, both are present in both texts → unchanged.
- **Catches real edits.** If the value or its line changed, the old quote is gone from the new text, so condition 2 fails → `changed`.
- **Not fooled by the value appearing elsewhere,** because the quote includes the label/context (prompt rule) and rule 1 also has to hold.
- Gap→gap: unchanged if both are gaps (the reviewer's "confirmed missing" carries over). Gap↔value: `changed`.
- No previous value for the key → `new`.

**Result:**
- `unchanged` + P has a latest review → insert a review on N with the same action/corrected_value/note, `origin='carried_over'`, `carried_from_review_id=P.review.id`.
- `unchanged` + P was never reviewed → N is pending (nothing to carry), `change_kind='unchanged'`.
- `changed`/`new` → pending, `previous_value_id` set so the UI shows the old value + old review side by side.

**Acceptance test (must pass, in `core` unit tests using the real fixture text):** invoice v1 fully reviewed → upload v2 → exactly the 2 changed fields are pending, all others are `carried_over`.

---

## 7. API (`apps/api`, Fastify + zod via `contracts`)

| Method | Path | Notes |
|---|---|---|
| `POST` | `/documents` | multipart: `type`, `file` (+ optional `title`). Validate type ∈ expected-fields, PDF magic bytes, size ≤ 10 MB. 201 `{document, version}` |
| `POST` | `/documents/:id/versions` | multipart `file`. Applies supersede. 201 |
| `GET` | `/documents` | list for the UI: id, title, type, current version #, status, progress counts (one query, no N+1) |
| `GET` | `/documents/:id` | current version, `status`, `error_message`, `parsed_text`, values (with latest review, effective value, derived state, `previous` value + its review), list of versions |
| `GET` | `/documents/:id/versions/:n` | same shape for a historical version (I9) |
| `GET` | `/documents/:id/progress` | `{pending, approved, corrected, carried_over, total}` for the current version |
| `POST` | `/values/:id/review` | `{action:'approve'} \| {action:'correct', value, note?}`. 409 if the version isn't current or isn't extracted |
| `POST` | `/documents/:id/retry` | failed → queued |
| `GET` | `/documents/:id/versions/:n/runs` | extraction runs (attempt, model, outcome, error, timings, prompt, raw response) for debugging |
| `GET` | `/healthz` | DB + Redis ping |

Errors: consistent `{error: {code, message}}`. Status `superseded` only appears on non-current versions, so the current-version status is always one of the four required values.

---

## 8. Review UI (`apps/web`)

**Data fetching (DECIDED): polling with TanStack Query,** `refetchInterval` = 2 s **only while** some visible document is `queued`/`extracting`, otherwise off; refetch on window focus. Why: extraction takes seconds, there are few concurrent users, and state changes happen at job boundaries. SSE/websockets would need a Redis pub/sub fan-out and reconnect handling for no visible gain. At scale → SSE (README).

**Document list (`/`)**
- Table: title, type, version `v2`, status badge (queued/extracting with spinner, extracted, failed + Retry button), progress bar + "**3 need review**".
- Sort: documents needing attention first (failed, then pending > 0).
- Upload form: type select + file. "Upload new version" action per row.

**Document detail (`/documents/:id`)**: the "5-second rule":
- Header: title, version selector (current by default; older versions read-only with a banner), status, a big summary line "**2 values need your review** · 5 carried over · 1 gap".
- **Values list sorted by attention:** pending changed → pending new/gaps → corrected/approved → carried over (collapsed group).
- Each value card: field label · effective value · state badge (`Pending`, `Changed`, `Approved`, `Corrected`, `Carried over ↺`) · **source quote** in a quote block · actions **Approve** / **Correct** (inline input + optional note).
- Changed values show a "**Previously (v1):** `$4,000.00` — approved" diff panel beside the new value.
- Gaps: a red/amber "No value found" card with the reason, still approvable/correctable.
- Right pane: document `parsed_text` with **all** evidence spans lightly highlighted and the selected value's span strongly highlighted (`<mark>` using `evidence_start/end`), scrolled into view on select. Clicking a highlight selects its value card.
- Plausibility warnings show as an amber "check this" badge on the card.
- **Version history:** the version selector loads `/documents/:id/versions/:n`. Older versions render read-only (actions hidden, banner "Viewing v1, read-only. Go to current →"), with their own text, values and reviews. Superseded versions show as "superseded, not extracted".
- **Extraction runs panel** (collapsible "Debug" drawer on the detail page): a list of runs per version with outcome, attempt, model, duration and error, plus expandable prompt and raw JSON response (`<pre>`, copy button).
- Failed state: an error message + Retry button in place of the values. A run that failed earlier and later succeeded still shows in the debug drawer.
- Keyboard shortcuts for speed: `j/k` to move between values, `a` to approve, `c` to correct.

Keep the styling plain. Clarity over polish.

---

## 9. Docker & local run

`docker-compose.yml` services:
- `postgres:16` (healthcheck, named volume), `redis:7` (healthcheck, **no persistence needed**, which is the point)
- `migrate`: one-shot → runs drizzle migrations, then the **idempotent seed** (reads `documents.json`, inserts v1 of each doc by `external_id` if missing, status `queued`). `restart: "no"`.
- `api` (port 3000), `worker`, `web` (port 5173 or nginx-served build on 8080). `depends_on: migrate: condition: service_completed_successfully`.
- `.env.example`: `ANTHROPIC_API_KEY=`, `LLM_PROVIDER=anthropic|fake`, `LLM_MODEL=`. If the key is missing, the worker logs a loud warning and uses `fake`.
- Single multi-stage Dockerfile using `turbo prune --docker` per app for small images and good layer caching.
- Seeded docs get extracted by the worker on first boot, since the seed leaves them `queued` and the reconciler enqueues them. No special path.

---

## 10. Tests ("test what's most likely to break")

**Unit (`packages/core`, fast, run in `turbo test`):**
- `normalize` / `validateEvidence`: whitespace/newline differences, smart quotes, ligatures, hallucinated quote → not found, offset mapping back to raw text is exact.
- `matchCarryOver`: unchanged with shifted text, unchanged with differently-worded quote, value changed, line removed, gap→gap, gap→value, new field, no previous review.
- **Fixture acceptance:** real parsed text of invoice v1/v2 + FakeLLM output → exactly 2 `changed`.
- Derived state/progress counting.

**Integration (`apps/worker`, `apps/api`; real Postgres + Redis via `docker compose -f docker-compose.test.yml` or testcontainers; FakeLLM):**
1. Upload → 201 fast (assert the LLM client was not called in the request path) → worker → `extracted` with values.
2. **Idempotency:** run the job handler twice concurrently for the same version → exactly one set of values; the second is a no-op/fenced.
3. **Zombie worker:** worker A claims, the lease is force-expired, the reconciler requeues, worker B completes, then A tries to commit → fenced out, no duplicates.
4. **Crash recovery:** claim then abandon (simulate kill) → reconciler → completes. After `MAX_ATTEMPTS` → `failed`.
5. **FLUSHALL:** create queued + extracting versions, `FLUSHALL`, run the reconciler → all complete; existing values/reviews untouched.
6. **Failure:** the FakeLLM throws / returns an invalid schema / the PDF is corrupt → `failed` with a message → retry → `extracted`.
7. **Hallucination:** the FakeLLM returns evidence not in the text → stored as a gap `evidence_not_found`.
8. **Supersede:** v2 uploaded while v1 is extracting → v1 `superseded`, no v1 values, v2 bases on the last extracted version.
9. **Carry-over e2e:** seed v1, review all, upload v2 → progress = `{pending: 2, carried_over: n-2}`; v1 still queryable with its reviews.
10. Review on a non-current version → 409.

**E2E (Playwright, `apps/e2e` package, `turbo test:e2e`, against the compose stack with `LLM_PROVIDER=fake`):**
- The list shows the seeded docs reaching `extracted` (the polling works).
- Open the invoice, approve all values, correct one with a note → the progress bar updates.
- Upload invoice v2 through the UI → exactly 2 cards pending with "Previously (v1)" panels; the rest show "Carried over"; the corrected value carried over with its correction.
- Switch to v1 in the version selector → read-only, reviews intact.
- Clicking a value highlights its evidence in the text pane.
- A gap card is visible with its reason.

Add `"test:e2e": { "dependsOn": ["^build"], "cache": false }` to `turbo.json`.

---

## 11. Phases & time budget (~12 h available)

| Phase | Scope | Est. | Done when |
|---|---|---|---|
| **P1 Skeleton** | pnpm+turbo monorepo, all packages stubbed with build/lint/typecheck/test, shared config, docker-compose with pg+redis, Dockerfile | 1 h | `pnpm turbo build lint typecheck test` green; `docker compose up` starts empty services |
| **P2 DB** | Drizzle schema §4, migrations, `migrate` service, idempotent seed from fixtures | 1 h | compose up → 3 docs, v1 `queued` |
| **P3 Core** | normalize, validateEvidence (+offset map), matchCarryOver, derived state + **all core unit tests incl. fixture acceptance** | 1.5 h | tests green |
| **P4 Extraction + worker** | unpdf parsing, prompt builder, Anthropic client, FakeClient, claim/heartbeat/fenced commit, failure path, reconciler | 2 h | seeded docs reach `extracted` with real LLM; kill worker mid-run → recovers |
| **P5 API** | all endpoints §7, multipart, supersede, retry, 409 rules | 1.5 h | curl through the full flow incl. v2 upload |
| **P6 Integration tests** | §10 items 1–10 | 1.5 h | green |
| **P7 UI** | list, upload, detail, review actions, previous-value panel, gaps, plausibility badge, polling, evidence highlighting, version-history selector, debug runs drawer, keyboard shortcuts | 2.5 h | the 5-second test passes on invoice v2; v1 browsable read-only; runs visible |
| **P8 E2E** | `apps/e2e` Playwright suite (§10), wired into turbo | 0.75 h | `turbo test:e2e` green against compose |
| **P9 Deploy** | Deploy the whole stack (see §11a) with a public URL | 0.75 h | live link works in incognito; seeded docs extracted |
| **P10 README + chaos run** | README §12, DECISIONS, manual chaos run on local **and** the deployed env (restart, kill worker mid-extraction, FLUSHALL, double upload, v2 during v1 extraction) | 1 h | a fresh clone runs per README |

Total ≈ 13.5 h of agent work. To fit the deadline, **run work in parallel where the dependencies allow**: once P2 is done, P3 (core) and the P5 API skeleton can go in separate agent sessions/worktrees. P7 UI can start against `contracts` with mocked data as soon as P5's schemas exist. P9 deploy config can be prepared while P6/P7 run. Merge back to main after each phase.

### 11a. Deployment (DECIDED: Railway, or Render as the fallback)
- Services: managed Postgres, managed Redis, `api`, `worker`, `web` (static build served by nginx or Railway static), plus a release/pre-deploy command running migrate + seed.
- Use the same Dockerfile targets as compose. Set `ANTHROPIC_API_KEY`, `LLM_PROVIDER=anthropic`, `DATABASE_URL`, `REDIS_URL`, `VITE_API_URL`/CORS origin.
- Add basic protection so the public link doesn't burn LLM credit: an upload rate limit (`@fastify/rate-limit`, e.g. 10 uploads/hour/IP) and a 2 MB file cap in production.
- Put the live URL at the top of the README.

**Personal deliverables (not code; leave ~45 min):** export the agent session logs → public Gist (one file per session); record a 5–8 min Loom (demo: upload → extracting → review → upload v2 → only 2 pending → `docker compose restart` + `FLUSHALL` live → walk through the decisions); check every link in an incognito window; submit at submit.lomilabs.ai before 23:59 UTC.

---

## 12. README outline (write from DECISIONS.md)

1. **Run it:** `cp .env.example .env`, add the key, `docker compose up`, open the UI. *What to click first:* invoice → review all → "Upload new version" with `fixtures/documents/<invoice v2>` → see exactly 2 pending.
2. **Monorepo layout & why:** §3.
3. **Schema & why:** §4. Versions → values (immutable) → reviews (append-only); correction as annotation.
4. **Extraction coordination:** Postgres-as-outbox, leases + fencing, reconciler, single retry system. A failure matrix: *Redis down at upload / Redis flushed / worker killed / Postgres down / LLM error / duplicate delivery*, and what happens in each.
5. **Open decisions** (table: decision · choice · why · alternative): correction model, supersede, carry-over definition, "verbatim" definition, polling, bytea storage, parsed_text stored, review-on-old-version = 409, BullMQ retries disabled, fake LLM fallback.
6. **What's next** (everything in scope was built; list the honest next steps, such as auth/reviewer identity, OCR, multi-page chunking).
7. **At 10,000 documents:** PDFs → S3 with presigned uploads; worker concurrency + LLM rate-limit budget (BullMQ limiter); batch/prompt caching; partition or archive `extraction_runs`; indexes on `(status, lease_expires_at)` and `(document_id, version_number)`; paginate the list; SSE instead of polling; reviewer assignment/locking; OCR path for scanned PDFs; multi-page docs → chunking with evidence still validated per chunk; observability (queue depth, extraction latency, gap rate, carry-over rate as a quality metric).

---

## 13. Agent working rules

- TypeScript strict, no `any` in `core`/`contracts`. Keep business logic out of route handlers.
- All DB writes that must be atomic go in a single transaction; no "write values, then update status" across two transactions.
- Never call the LLM or parse PDFs in the API process.
- Don't mutate `extracted_values` or `reviews` rows; only insert.
- Don't hardcode field names or document ids; read the fixtures.
- After each phase: green turbo pipeline + commit. Add any new decision to `docs/DECISIONS.md` in one line: *decision — choice — why*.