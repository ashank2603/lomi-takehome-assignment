#!/usr/bin/env bash
# Deploys the current working tree to the EC2 box created by infra/terraform.
#   deploy/push.sh <elastic-ip> [ssh-key-path]
# Requires a local .env with GROQ_API_KEY. BETTER_AUTH_URL and BETTER_AUTH_SECRET
# are set for the box automatically (the secret is generated once and kept).
set -euo pipefail

HOST="${1:?usage: deploy/push.sh <elastic-ip> [ssh-key]}"
KEY="${2:-$HOME/.ssh/id_ed25519}"
REMOTE="ubuntu@${HOST}"
SSH=(ssh -i "$KEY" -o StrictHostKeyChecking=accept-new "$REMOTE")
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

[ -f "$ROOT/.env" ] || { echo "missing $ROOT/.env"; exit 1; }
# shellcheck disable=SC1091
set -a; . "$ROOT/.env"; set +a

echo "Waiting for Docker on $HOST (cloud-init)…"
until "${SSH[@]}" 'docker compose version >/dev/null 2>&1'; do sleep 5; done

rsync -az --delete -e "ssh -i $KEY" \
  --exclude node_modules --exclude '.git' --exclude dist --exclude .turbo --exclude data --exclude .env --exclude .env.secret --exclude .next \
  "$ROOT/" "$REMOTE:~/app/"

# Reuse the box's auth secret if it has one, so redeploys don't sign everyone out.
SECRET="$("${SSH[@]}" "grep -s '^BETTER_AUTH_SECRET=' ~/app/.env.secret | cut -d= -f2-" || true)"
if [ -z "$SECRET" ]; then
  SECRET="$(openssl rand -hex 32)"
  "${SSH[@]}" "umask 077; echo BETTER_AUTH_SECRET=$SECRET > ~/app/.env.secret"
fi
{ grep -v -e '^BETTER_AUTH_SECRET=' -e '^BETTER_AUTH_URL=' "$ROOT/.env"
  echo "BETTER_AUTH_SECRET=$SECRET"
  echo "BETTER_AUTH_URL=http://${HOST}"
} | "${SSH[@]}" 'cat > ~/app/.env && chmod 600 ~/app/.env'

"${SSH[@]}" 'cd ~/app && docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build'
echo "Deployed: http://${HOST}  (sign in with an account from CREDENTIALS.md)"
