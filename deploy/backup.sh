#!/usr/bin/env bash
# Back up the Diamond Insights database to BACKUP_DIR (from .env), keeping the last 14 nights.
# install.sh runs this nightly from cron; run it by hand any time. Restore with:
#   gunzip -c <file>.sql.gz | docker compose exec -T postgres psql -U diamond diamond
set -euo pipefail
cd "$(dirname "$0")/.."
dir=$(grep '^BACKUP_DIR=' .env | cut -d= -f2- || true)
dir=${dir:-/var/backups/diamond}
mkdir -p "$dir"
out="$dir/diamond-$(date +%F-%H%M).sql.gz"
docker compose exec -T postgres pg_dump -U diamond diamond | gzip > "$out.part"
mv "$out.part" "$out"
find "$dir" -name 'diamond-*.sql.gz' -mtime +14 -delete
echo "$(date '+%F %T') backed up to $out ($(du -h "$out" | cut -f1))"
