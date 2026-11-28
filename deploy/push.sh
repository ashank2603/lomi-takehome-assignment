#!/usr/bin/env bash
# Deploys the backend (API, worker, Postgres, Redis, Caddy) to the EC2 box created
# by infra/terraform. The web app is deployed separately on Vercel.
#
#   deploy/push.sh <elastic-ip> <vercel-url> [ssh-key-path]
#   deploy/push.sh 3.28.10.5 https://lomi-review.vercel.app
#
# Requires a local .env with GROQ_API_KEY. Generates (once, then reuses) the
# Better Auth secret and the Vercel↔EC2 proxy secret, and prints the two
# environment variables to set on Vercel.
set -euo pipefail

HOST="${1:?usage: deploy/push.sh <elastic-ip> <vercel-url> [ssh-key]}"
WEB_URL="${2:?usage: deploy/push.sh <elastic-ip> <vercel-url> [ssh-key]}"
WEB_URL="${WEB_URL%/}"
KEY="${3:-$HOME/.ssh/id_ed25519}"
REMOTE="ubuntu@${HOST}"
SSH=(ssh -i "$KEY" -o StrictHostKeyChecking=accept-new "$REMOTE")
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
API_DOMAIN="${API_DOMAIN:-${HOST//./-}.sslip.io}"

[ -f "$ROOT/.env" ] || { echo "missing $ROOT/.env"; exit 1; }

echo "Waiting for Docker on $HOST (cloud-init)…"
until "${SSH[@]}" 'docker compose version >/dev/null 2>&1'; do sleep 5; done

rsync -az --delete -e "ssh -i $KEY" \
  --exclude node_modules --exclude '.git' --exclude dist --exclude .turbo --exclude .next \
  --exclude data --exclude .env --exclude .env.secret \
  "$ROOT/" "$REMOTE:~/app/"

# Secrets are generated on first deploy and kept on the box, so redeploys don't
# sign everyone out or require updating Vercel.
"${SSH[@]}" 'umask 077; touch ~/app/.env.secret
  grep -q "^BETTER_AUTH_SECRET=" ~/app/.env.secret || echo "BETTER_AUTH_SECRET=$(openssl rand -hex 32)" >> ~/app/.env.secret
  grep -q "^PROXY_SECRET=" ~/app/.env.secret || echo "PROXY_SECRET=$(openssl rand -hex 32)" >> ~/app/.env.secret'
PROXY_SECRET="$("${SSH[@]}" "grep '^PROXY_SECRET=' ~/app/.env.secret | cut -d= -f2-")"

{ grep -v -e '^BETTER_AUTH_SECRET=' -e '^BETTER_AUTH_URL=' -e '^PROXY_SECRET=' -e '^API_DOMAIN=' "$ROOT/.env" || true
  echo "BETTER_AUTH_URL=${WEB_URL}"
  echo "API_DOMAIN=${API_DOMAIN}"
} | "${SSH[@]}" 'cat - ~/app/.env.secret > ~/app/.env && chmod 600 ~/app/.env'

"${SSH[@]}" 'cd ~/app && docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build --remove-orphans'

cat <<MSG

Backend deployed: https://${API_DOMAIN}/health

Set these on the Vercel project (Settings → Environment Variables, Production), then redeploy it:
  API_URL=https://${API_DOMAIN}
  PROXY_SECRET=${PROXY_SECRET}

Sign in at ${WEB_URL} with an account from CREDENTIALS.md.
MSG
