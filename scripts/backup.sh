#!/bin/bash
# Backs up a server that runs with Docker Compose to a restic repository: a fresh snapshot of the database, all music and covers,
# and the configuration. Setup and restoring: docs/server.md, "Backups".
# Needs RESTIC_REPOSITORY and RESTIC_PASSWORD_FILE. HOMEJAM_DATA is the folder that is mounted as /data (default: ./data).
set -euo pipefail
cd "$(dirname "$0")/.."
data=$(realpath "${HOMEJAM_DATA:-data}")

docker compose exec -T homejam python -m homejam.backup
# The snapshot has to be the one of this server, and not of another folder.
if [[ -z $(find "$data/backups/latest.db" -mmin -10) ]]; then
  echo "$data/backups/latest.db is not new. Is HOMEJAM_DATA the folder of this server?" >&2
  exit 1
fi

# The snapshot comes first: songs that are added or deleted from here on are at most superfluous or missing files.
# The live database is left out because a copy of it while it is written to can be damaged.
config=()
for file in .env compose*.yaml; do
  [[ -f $file ]] && config+=("$PWD/$file")
done
restic backup --tag homejam --exclude-caches \
  --exclude "$data/tmp" --exclude "$data/homejam.db*" --exclude "$data/backups/homejam-*.db" \
  "$data" "${config[@]}"
