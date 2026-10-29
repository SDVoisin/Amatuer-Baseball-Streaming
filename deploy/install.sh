#!/usr/bin/env bash
# Install Diamond Insights on a fresh Ubuntu/Debian server, served over https at your domain.
#
#   1. Point your domain's DNS at this server: an A record for app.diamondinsightsnetwork.com (or
#      whichever name you use) with this server's public IPv4 address.
#   2. Copy this repo to the server (git clone, or scp the folder), cd into it, and run:
#        deploy/install.sh app.diamondinsightsnetwork.com you@example.com "Your Name" "Your League"
#
# Video is kept on an attached storage disk when there is one: give its folder as a 5th argument,
# or it uses the one disk mounted under /mnt (a DigitalOcean volume, say). Otherwise it's kept on
# the main disk.
#
# It also sets up nightly database backups (kept 14 days), swap space on small servers, and log
# size limits.
#
# Run it again to update: it pulls the latest code, keeps .env (and so everyone's sign-ins) and
# restarts with the new version.
set -euo pipefail
USAGE='Usage: deploy/install.sh <domain> <admin email> "<admin name>" "<league name>" [video folder]'
DOMAIN=${1:?$USAGE}
EMAIL=${2:?$USAGE}
NAME=${3:?$USAGE}
LEAGUE=${4:?$USAGE}
MEDIA=${5:-}
if [ "$(id -u)" -ne 0 ]; then exec sudo "$0" "$@"; fi
cd "$(dirname "$0")/.."
REPO=$(pwd)

if [ -f .env ] && [ -d .git ] && git symbolic-ref -q HEAD >/dev/null; then
  echo "Updating the code…"
  git pull --ff-only
fi

if ! command -v docker >/dev/null; then
  echo "Installing Docker…"
  curl -fsSL https://get.docker.com | sh
fi

# Building the image and transcoding video both want memory; give small servers some swap.
mem_kb=$(awk '/MemTotal/ {print $2}' /proc/meminfo)
if [ -z "$(swapon --show --noheadings)" ] && [ "$mem_kb" -lt 7500000 ] && [ ! -e /swapfile ]; then
  echo "Adding 2 GB of swap…"
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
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

  if [ -z "$MEDIA" ]; then
    # The one storage disk mounted under /mnt, if there is exactly one.
    mapfile -t disks < <(findmnt -rn -o TARGET | grep '^/mnt/' || true)
    if [ ${#disks[@]} -eq 1 ]; then MEDIA="${disks[0]}/diamond-media"; fi
  fi
  if [ -n "$MEDIA" ]; then
    mkdir -p "$MEDIA"
    chown 1000:1000 "$MEDIA" # the app runs as the image's "node" user
    echo "MEDIA_DIR=$MEDIA" >> .env
    echo "Video will be kept in $MEDIA"
  else
    echo "No storage disk found: video will be kept on the main disk."
  fi
fi

# Nightly database backups, beside the video when it's on a storage disk.
if ! grep -q '^BACKUP_DIR=' .env; then
  media_dir=$(grep '^MEDIA_DIR=' .env | cut -d= -f2- || true)
  echo "BACKUP_DIR=${media_dir:+$(dirname "$media_dir")/diamond-backups}" | sed 's|=$|=/var/backups/diamond|' >> .env
fi
cat > /etc/cron.d/diamond-insights-backup <<CRON
# Diamond Insights: back up the database every night at 3:30 (server time).
30 3 * * * root $REPO/deploy/backup.sh >> /var/log/diamond-insights-backup.log 2>&1
CRON

ip=$(curl -fs --max-time 5 https://api.ipify.org || true)
resolved=$(getent ahostsv4 "$DOMAIN" | awk '{print $1; exit}' || true)
if [ -n "$ip" ] && [ "$resolved" != "$ip" ]; then
  echo
  echo "Note: $DOMAIN points to '${resolved:-nothing yet}', but this server is $ip."
  echo "The site starts anyway; its https certificate is issued as soon as the DNS record points here."
  echo
fi

echo "Building and starting Diamond Insights (the first time takes 5–10 minutes)…"
docker compose --profile full --profile https up -d --build --remove-orphans

echo "Waiting for it to start…"
healthy=""
for _ in $(seq 1 100); do
  if docker compose exec -T api node -e "fetch('http://localhost:4000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then
    healthy=1
    break
  fi
  sleep 3
done
if [ -z "$healthy" ]; then
  echo "Diamond Insights didn't start. The last log lines:"
  docker compose --profile full --profile https logs --tail 40 api
  exit 1
fi
docker image prune -f >/dev/null || true

if docker compose exec -T postgres psql -U diamond -d diamond -Atc "select count(*) from users" 2>/dev/null | grep -qx 0; then
  docker compose exec -T api pnpm --silent league:setup "$LEAGUE" "$EMAIL" "$NAME"
else
  echo "Diamond Insights is updated and running at https://$DOMAIN"
fi
