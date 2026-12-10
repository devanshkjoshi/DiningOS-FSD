#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v javac >/dev/null 2>&1; then
  echo "Error: Java compiler (javac) not found. Install JDK 17 or newer." >&2
  exit 1
fi

JAR=$(find lib -maxdepth 1 -name 'mariadb-java-client-*.jar' -print -quit)
if [ -z "$JAR" ]; then
  echo "Error: MariaDB JDBC driver missing. Place mariadb-java-client-<version>.jar in backend/lib/." >&2
  exit 1
fi

rm -rf out
mkdir -p out

echo "Compiling DiningOS Java backend..."
javac -Xlint:none -cp "$JAR" -d out src/diningos/*.java
echo "Build succeeded -> backend/out/"
