#!/usr/bin/env bash
# Deploys the current working tree to the EC2 box created by infra/terraform.
#   deploy/push.sh <elastic-ip> [ssh-key-path]
# Requires a local .env with GROQ_API_KEY, BASIC_AUTH_USER and BASIC_AUTH_PASSWORD.
set -euo pipefail

HOST="${1:?usage: deploy/push.sh <elastic-ip> [ssh-key]}"
KEY="${2:-$HOME/.ssh/id_ed25519}"
REMOTE="ubuntu@${HOST}"
SSH=(ssh -i "$KEY" -o StrictHostKeyChecking=accept-new "$REMOTE")
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

[ -f "$ROOT/.env" ] || { echo "missing $ROOT/.env"; exit 1; }
# shellcheck disable=SC1091
set -a; . "$ROOT/.env"; set +a
: "${BASIC_AUTH_USER:?set BASIC_AUTH_USER in .env}"
: "${BASIC_AUTH_PASSWORD:?set BASIC_AUTH_PASSWORD in .env}"

echo "Waiting for Docker on $HOST (cloud-init)…"
until "${SSH[@]}" 'docker compose version >/dev/null 2>&1'; do sleep 5; done

rsync -az --delete -e "ssh -i $KEY" \
  --exclude node_modules --exclude '.git' --exclude dist --exclude .turbo --exclude data --exclude .env \
  "$ROOT/" "$REMOTE:~/app/"

# Caddy wants a bcrypt hash, never the plaintext password.
HASH="$("${SSH[@]}" "docker run --rm caddy:2 caddy hash-password --plaintext '$BASIC_AUTH_PASSWORD'")"
{ grep -v '^BASIC_AUTH_HASH=' "$ROOT/.env"; printf "BASIC_AUTH_HASH='%s'\n" "$HASH"; } | "${SSH[@]}" 'cat > ~/app/.env && chmod 600 ~/app/.env'

"${SSH[@]}" 'cd ~/app && docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build'
echo "Deployed: http://${HOST}  (user: ${BASIC_AUTH_USER})"
