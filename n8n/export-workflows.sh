#!/usr/bin/env bash
# Export every n8n workflow into n8n/workflows/*.json, safe to commit.
#   ./n8n/export-workflows.sh
# 1. Exports from the running container (one file per workflow).
# 2. Strips "shared" (instance-specific project/owner info, may contain your
#    name/email) - it isn't needed to import.
# 3. Clears "staticData": runtime state such as the notification workflow's
#    seen-eventId list (dedupe), not part of the workflow's design.
# 4. Fails if the shared secret appears anywhere in the exported files.
set -euo pipefail
cd "$(dirname "$0")/.."

docker compose exec -T n8n n8n export:workflow --all --separate --pretty --output=/workflows/ >/dev/null

for f in n8n/workflows/*.json; do
  node -e '
    const fs = require("fs"); const f = process.argv[1];
    const w = JSON.parse(fs.readFileSync(f, "utf8"));
    delete w.shared;
    w.staticData = null;
    fs.writeFileSync(f, JSON.stringify(w, null, 2) + "\n");
  ' "$f"
done

# Rename n8n's "<id>.json" files to readable names.
for f in n8n/workflows/*.json; do
  name=$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).name' "$f" \
    | sed 's/^LendLoop - //' | tr '[:upper:] ' '[:lower:]-' | tr -cd 'a-z0-9-')
  [ "$f" = "n8n/workflows/$name.json" ] || mv "$f" "n8n/workflows/$name.json"
done

secret=$(sed -n 's/^LENDLOOP_WEBHOOK_SECRET=//p' n8n/.env)
if [ -n "$secret" ] && grep -rqF "$secret" n8n/workflows/; then
  echo "ERROR: shared secret found in n8n/workflows/ - do not commit" >&2
  exit 1
fi
echo "Exported: $(ls n8n/workflows/*.json | xargs -n1 basename | tr '\n' ' ')"
echo "Secret check: LENDLOOP_WEBHOOK_SECRET not found in any exported file."
