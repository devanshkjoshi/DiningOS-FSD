#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
if [ -f "load-dev-env.sh" ]; then
  # shellcheck disable=SC1091
  . ./load-dev-env.sh
fi

if [ "$#" -eq 1 ] && { [ "$1" = "apply" ] || [ "$1" = "mark-baseline" ]; }; then
  :
elif [ "$#" -eq 4 ] && [ "$1" = "apply" ] \
    && [ "$2" = "--approve-destructive" ] \
    && [[ "$3" =~ ^V[1-9][0-9]*$ ]] \
    && [[ "$4" =~ ^[0-9a-f]{64}$ ]]; then
  :
else
  echo "Usage: ./migrate.sh apply [--approve-destructive V<version> <sha256>] | mark-baseline" >&2
  exit 2
fi

JAR=$(find lib -maxdepth 1 -name 'mariadb-java-client-*.jar' -print -quit)
if [ -z "$JAR" ]; then
  echo "MariaDB JDBC driver missing. Add mariadb-java-client-<version>.jar to backend/lib/" >&2
  exit 1
fi

mkdir -p out
javac -cp "$JAR" -d out src/diningos/*.java
java -cp "out:$JAR" diningos.MigrationRunner "$@"
