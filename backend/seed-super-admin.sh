#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if [ -f "./load-dev-env.sh" ]; then
  # shellcheck disable=SC1091
  source "./load-dev-env.sh"
fi

./build.sh
node src/db.js --check-readiness

exec node src/seed-super-admin.js
