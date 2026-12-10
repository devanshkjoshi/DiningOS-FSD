#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"

if [ -f "load-dev-env.sh" ]; then
  # shellcheck disable=SC1091
  . ./load-dev-env.sh
fi

./build.sh

JAR=$(find lib -maxdepth 1 -name 'mariadb-java-client-*.jar' -print -quit)
echo "Checking MariaDB connectivity and schema readiness..."
java -cp "out:$JAR" diningos.Database --check-readiness

echo "Starting DiningOS backend..."
exec java -cp "out:$JAR" diningos.Main
