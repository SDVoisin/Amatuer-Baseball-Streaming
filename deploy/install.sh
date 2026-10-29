#!/usr/bin/env bash
# Install Diamond Insights on a fresh Ubuntu/Debian server, served over https at your domain.
#
#   1. Point your domain's DNS at this server: an A record for diamondinsightsnetwork.com (or a
#      subdomain) with this server's IP address. Wait until `ping diamondinsightsnetwork.com` shows it.
#   2. Copy this repo to the server (git clone, or scp the folder), cd into it, and run:
#        sudo deploy/install.sh diamondinsightsnetwork.com you@example.com "Your Name" "Your League"
#
# Safe to run again: it keeps the existing .env (and so everyone's sign-ins) and just updates.
set -euo pipefail
DOMAIN=${1:?Usage: deploy/install.sh <domain> <admin email> "<admin name>" "<league name>"}
EMAIL=${2:?admin email}
NAME=${3:?admin name}
LEAGUE=${4:?league name}
cd "$(dirname "$0")/.."

if ! command -v docker >/dev/null; then
  echo "Installing Docker…"
  curl -fsSL https://get.docker.com | sh
fi

if [ ! -f .env ]; then
  echo "Writing .env with new random secrets…"
  cat > .env <<ENV
DOMAIN=$DOMAIN
WEB_ORIGIN=https://$DOMAIN
SESSION_SECRET=$(openssl rand -base64 48 | tr -d '\n')
POSTGRES_PASSWORD=$(openssl rand -hex 24)
TRUST_PROXY=true
KEEP_ORIGINALS=true
ENV
  chmod 600 .env
fi

ip=$(curl -fsS https://api.ipify.org || true)
resolved=$(getent ahostsv4 "$DOMAIN" | awk '{print $1; exit}' || true)
if [ -n "$ip" ] && [ "$resolved" != "$ip" ]; then
  echo "Warning: $DOMAIN points to '${resolved:-nothing}', but this server is $ip."
  echo "The https certificate can't be issued until the DNS record points here."
fi

docker compose --profile full --profile https up -d --build
echo "Waiting for Diamond Insights to start…"
for _ in $(seq 1 60); do
  docker compose exec -T api node -e "fetch('http://localhost:4000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null && break
  sleep 3
done

if docker compose exec -T postgres psql -U diamond -d diamond -Atc "select count(*) from users" 2>/dev/null | grep -qx 0; then
  docker compose exec -T api pnpm --silent league:setup "$LEAGUE" "$EMAIL" "$NAME"
else
  echo "Diamond Insights is updated and running at https://$DOMAIN"
fi
