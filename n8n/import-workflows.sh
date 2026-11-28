#!/usr/bin/env bash
# Import and publish all workflows from n8n/workflows/ into the running n8n.
#   ./n8n/import-workflows.sh
set -euo pipefail
cd "$(dirname "$0")/.."

for f in n8n/workflows/*.json; do
  id=$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).id' "$f")
  docker compose exec -T n8n n8n import:workflow --input="/workflows/$(basename "$f")"
  docker compose exec -T n8n n8n publish:workflow --id="$id"
done
# Webhook routes are registered at startup; restart so they're live now.
docker compose restart n8n
