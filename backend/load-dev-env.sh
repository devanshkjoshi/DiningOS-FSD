# Shared helper sourced by run.sh, seed-super-admin.sh, and migrate.sh.
# Loads backend/.env only when DININGOS_ENV is development (default) and never
# overrides environment variables already exported in the caller's shell.
if [ "${DININGOS_ENV:-development}" = "development" ] && [ -f ".env" ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      ''|\#*) continue ;;
    esac
    key="${line%%=*}"
    val="${line#*=}"
    key="${key#"${key%%[![:space:]]*}"}"
    key="${key%"${key##*[![:space:]]}"}"
    case "$key" in
      [A-Za-z_][A-Za-z0-9_]*)
        if ! printenv "$key" >/dev/null 2>&1; then
          export "$key=$val"
        fi
        ;;
    esac
  done < ".env"
fi
