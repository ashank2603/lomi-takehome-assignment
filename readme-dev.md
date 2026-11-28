# Developer guide

This file describes the repo as it stands: a pnpm + Turborepo skeleton, plus a Fastify process in `@lomi/api` with a base health route. The worker, review UI, database, and Docker Compose stack are not built yet. `README.md` is the assignment brief.

## Requirements

- Node.js 22 or newer
- pnpm 12.23.0 (`packageManager` in the root `package.json`)

Enable Corepack if `pnpm` is not already that version:

```sh
corepack enable
corepack prepare pnpm@12.23.0 --activate
```

## Setup

From the repo root:

```sh
pnpm install
```

`pnpm-workspace.yaml` allows the `esbuild` install script, which Vitest needs. A fresh install should finish without an extra approval prompt.

Environment variables are not read by anything yet. `.env.example` lists what later stages will use (`DATABASE_URL`, `REDIS_URL`, `LLM_PROVIDER`, API keys, basic auth for EC2).

## Run the pipeline

```sh
pnpm build
pnpm typecheck
pnpm lint
pnpm test
```

Or all four through Turbo:

```sh
pnpm turbo build typecheck lint test
```

What each script does today:

| Script | Behavior |
| --- | --- |
| `build` | `tsc` for every package that has source. Outputs go to that package's `dist/`. |
| `typecheck` | `tsc --noEmit`. Depends on dependencies being built first. |
| `lint` | ESLint on each package's `src/`. Config is the root `eslint.config.js`. |
| `test` | Vitest. `@lomi/api` checks `GET /` and `GET /health`. Other packages still pass with no test files. |
| `dev` | `turbo dev`. Starts `@lomi/api` on port 3001. |

Run the API:

```sh
pnpm --filter @lomi/api dev
```

Then open `http://localhost:3001/` or `http://localhost:3001/health`. Both return JSON naming `@lomi/api`. Override the bind address with `PORT` and `HOST`. `pnpm --filter @lomi/api test` hits those routes without leaving the server running.

Run one package:

```sh
pnpm --filter @lomi/core test
pnpm --filter @lomi/api build
```

## Layout

```
apps/
  api/                 Fastify HTTP API. GET / and GET /health are live.
  worker/              Queue consumer and Postgres reconciler.
  web/                 Review UI. Framework not chosen yet.
packages/
  config/              Shared tsconfig (@lomi/config/tsconfig.base.json).
  core/                Pure domain logic. No I/O.
  contracts/           HTTP types shared by the API and the web app.
  db/                  Postgres schema, migrations, and client.
  extraction/          PDF parsing and the LLM client. Depends on core.
  queue/               BullMQ connection and the extract-job contract.
docker/                Image builds. Empty.
deploy/                EC2 push script. Empty.
infra/terraform/       EC2 Terraform. Empty.
fixtures/              Sample PDFs, documents.json, expected-fields.json.
```

Dependency direction:

- `apps/api` → `contracts`, `db`, `queue`
- `apps/worker` → `core`, `db`, `extraction`, `queue`
- `apps/web` → `contracts`
- `packages/extraction` → `core`

`fixtures/` is the assignment data. Nothing loads it yet.

## What is not running

- No `docker compose` file, so Postgres, Redis, and the apps do not start together.
- No migrations or seed. The API does not talk to a database yet.
- `@lomi/api` listens on port 3001. The other packages still only export a `packageId`.
