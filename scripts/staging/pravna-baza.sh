#!/usr/bin/env bash
# Staging: the legal texts database ductus_legal on a managed PostgreSQL (Render) whose
# owner is LOGIN CREATEROLE CREATEDB, no SUPERUSER, no BYPASSRLS. No migration is
# changed (D-91); db/legal/local/migrator.sql is not used (it needs a superuser).
# Run by hand in the repository root (bash: Git Bash or WSL). Needs only psql 15+ (\getenv),
# awk and openssl (or perl); no pnpm install.
#
#   bash scripts/staging/pravna-baza.sh     provision (first run) or only verify (later runs)
#
# Environment (nothing is written to disk; prompts are hidden):
#   PRAVNA_HOST, PRAVNA_PORT (5432)   the EXTERNAL host of the instance while you run this
#   PRAVNA_OWNER                      the owner login of the instance
#   PRAVNA_OWNER_PASSWORD             asked for when unset
#   PRAVNA_BAZA_VEZE                  a database the owner connects to first (default: postgres)
#   PRAVNA_SSLMODE                    default require
#   PRAVNA_APP_LOGIN                  the app login to make, default ductura_stg_legal
#   PRAVNA_APP_PASSWORD               its password; asked for when unset
#
# What it does, and why (details: scripts/staging/pravna-baza.sql):
#  1. A throwaway helper role makes the legal roles, so that the helper, not the owner,
#     holds the ADMIN that PostgreSQL 16+ gives the creator of a role. The roles migration
#     refuses every such ADMIN and a non-superuser cannot revoke it; DROP ROLE of the helper does.
#  2. The migrator cannot be reached by membership (the migration refuses that too), and the
#     migration refuses a migrator that may log in. So the migrator gets LOGIN with a random
#     one-use password, this script opens ONE session as the migrator, and only then the
#     owner turns LOGIN off and drops the helper. LOGIN is read only when a connection starts,
#     so the open session goes on and runs every migration (db/legal/migrations, in order,
#     recorded in public.schema_migrations as dbmate does) against a clean catalogue.
#  3. The app login (member of ductus_legal_app) is granted by the owner, not the helper, so
#     that grant outlives the helper.
# LIMIT: afterwards nobody can make the migrator log in again (no superuser, no ADMIN), so a
# NEW legal migration cannot be run on this instance: provision a fresh instance, or have a
# superuser do it. The same dead end follows a migration that fails after step 2. Rehearse
# first against a local cluster whose owner is not a superuser, and on failure start again
# from a new instance. Decide before the first run.
set -euo pipefail
# Git Bash would turn a password that looks like a path into a Windows path before psql.exe sees it.
export MSYS2_ENV_CONV_EXCL='PRAVNA_OWNER_PASSWORD;PRAVNA_APP_PASSWORD;PRAVNA_APP_PW;PRAVNA_MIGRATOR_PW;PGPASSWORD'

cd "$(dirname "$0")/../.."
SQL=scripts/staging/pravna-baza.sql
MIGRATIONS=db/legal/migrations
[ -f "$SQL" ] && [ -d "$MIGRATIONS" ] || { echo "Run it in the repository root (no $SQL)." >&2; exit 1; }
command -v psql >/dev/null || { echo "No psql (15 or newer) in PATH." >&2; exit 1; }
command -v awk >/dev/null || { echo "No awk in PATH." >&2; exit 1; }

: "${PRAVNA_HOST:?set PRAVNA_HOST}"
: "${PRAVNA_OWNER:?set PRAVNA_OWNER}"
PRAVNA_PORT="${PRAVNA_PORT:-5432}"
PRAVNA_BAZA_VEZE="${PRAVNA_BAZA_VEZE:-postgres}"
PRAVNA_APP_LOGIN="${PRAVNA_APP_LOGIN:-ductura_stg_legal}"
export PGSSLMODE="${PRAVNA_SSLMODE:-require}" PGCONNECT_TIMEOUT=15 PRAVNA_APP_LOGIN
case "$PRAVNA_APP_LOGIN" in *[!a-z0-9_]*|"") echo "PRAVNA_APP_LOGIN: only a-z, 0-9, _ ." >&2; exit 1;; esac

tajna() { # $1 variable, $2 prompt
  if [ -z "${!1:-}" ]; then
    local v; read -rsp "$2: " v; echo
    [ -n "$v" ] || { echo "Empty, stopping." >&2; exit 1; }
    printf -v "$1" '%s' "$v"
  fi
  export "$1"
}
tajna PRAVNA_OWNER_PASSWORD "Password of the owner $PRAVNA_OWNER"

owner_psql() { # $1 database, rest psql args
  local db="$1"; shift
  PGPASSWORD="$PRAVNA_OWNER_PASSWORD" psql -X -q -v ON_ERROR_STOP=1 -h "$PRAVNA_HOST" -p "$PRAVNA_PORT" -U "$PRAVNA_OWNER" -d "$db" "$@"
}
faza() { owner_psql "$PRAVNA_BAZA_VEZE" -v faza="$1" -f "$SQL"; }
app_psql() {
  PGPASSWORD="$PRAVNA_APP_PASSWORD" psql -X -q -v ON_ERROR_STOP=1 -h "$PRAVNA_HOST" -p "$PRAVNA_PORT" -U "$PRAVNA_APP_LOGIN" -d ductus_legal -v faza=app -f "$SQL"
}

# What the instance is, and where this run stands.
IFS='|' read -r SUPER CREATEROLE CREATEDB BYPASS VERSION MIG HELPER < <(owner_psql "$PRAVNA_BAZA_VEZE" -tA -F '|' -c "
  SELECT r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolbypassrls, current_setting('server_version_num')::int / 10000,
         EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ductus_legal_migrator'),
         EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ductus_legal_helper')
  FROM pg_roles r WHERE r.rolname = current_user" | tr -d '\r')
echo "PostgreSQL $VERSION; owner $PRAVNA_OWNER: superuser=$SUPER createrole=$CREATEROLE createdb=$CREATEDB bypassrls=$BYPASS"
[ "$VERSION" -ge 16 ] || { echo "PostgreSQL 16 or newer expected." >&2; exit 1; }
[ "$CREATEROLE" = t ] && [ "$CREATEDB" = t ] || { echo "The owner needs CREATEROLE and CREATEDB." >&2; exit 1; }
[ "$SUPER" = f ] || echo "WARNING: the owner is a superuser; this is not the managed-instance case this script proves."

if [ "$MIG" = t ] && [ "$HELPER" = f ]; then
  echo "ductus_legal_migrator exists and there is no helper: provisioned earlier. Verifying only."
  faza provjera
  tajna PRAVNA_APP_PASSWORD "Password of the app login $PRAVNA_APP_LOGIN (to test the connection)"
  app_psql
  echo "Nothing to change. A new legal migration needs a fresh instance (see the top of this file)."
  exit 0
fi

tajna PRAVNA_APP_PASSWORD "Password of the app login $PRAVNA_APP_LOGIN"
export PRAVNA_APP_PW="$PRAVNA_APP_PASSWORD"
if command -v openssl >/dev/null; then PRAVNA_MIGRATOR_PW="$(openssl rand -hex 24)"
else PRAVNA_MIGRATOR_PW="$(perl -e 'open F,"</dev/urandom"; read F,$b,24; print unpack("H*",$b)')"; fi
export PRAVNA_MIGRATOR_PW
[ "${#PRAVNA_MIGRATOR_PW}" -eq 48 ] || { echo "No random password." >&2; exit 1; }

# The migrations as one psql script: the ledger is dbmate's table, each pending migration is its
# up section in its own transaction, an applied one is skipped (so a repeat run changes nothing).
migracije() {
  echo '\set ON_ERROR_STOP on'
  echo "SET search_path = pg_catalog, public;"
  echo "CREATE TABLE IF NOT EXISTS public.schema_migrations (version varchar(128) PRIMARY KEY);"
  local f v
  for f in "$MIGRATIONS"/*.sql; do
    v="$(basename "$f")"; v="${v%%_*}"
    case "$v" in ''|*[!0-9]*) echo "Migration name without a numeric version: $f" >&2; return 1;; esac
    if grep -qE '^-- migrate:up[[:space:]]+[a-z]' "$f"; then echo "Migration option in $f is not supported here." >&2; return 1; fi
    echo "SELECT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '$v') AS done \\gset"
    echo '\if :done'
    echo "\\echo 'migration $v: already applied'"
    echo '\else'
    echo "\\echo 'migration $v: applying'"
    echo 'BEGIN;'
    awk '/^-- migrate:up/ {u=1; next} /^-- migrate:down/ {u=0} u' "$f"
    echo "INSERT INTO public.schema_migrations (version) VALUES ('$v');"
    echo 'COMMIT;'
    echo '\endif'
  done
}
migracije >/dev/null   # a broken migration file stops here, before anything irreversible

# Waits (owner connection) until the migrator session exists.
cekaj_sesiju() {
  local i n
  for i in $(seq 1 60); do
    n="$(owner_psql "$PRAVNA_BAZA_VEZE" -tA -c "SELECT count(*) FROM pg_stat_activity WHERE datname = 'ductus_legal' AND usesysid = 'ductus_legal_migrator'::regrole" | tr -d '\r')"
    [ "$n" -ge 1 ] && return 0
    sleep 0.5
  done
  echo "The migrator session did not appear." >&2; return 1
}

echo "== Phase a: helper, legal roles, app login, database"
faza a

echo "== Phase b + migrations: one session as ductus_legal_migrator"
{
  cekaj_sesiju
  faza b >&2
  migracije
} | PGPASSWORD="$PRAVNA_MIGRATOR_PW" psql -X -q -v ON_ERROR_STOP=1 -h "$PRAVNA_HOST" -p "$PRAVNA_PORT" -U ductus_legal_migrator -d ductus_legal

echo "== Verification (owner)"
faza provjera
echo "== Verification (app login $PRAVNA_APP_LOGIN)"
app_psql
unset PRAVNA_MIGRATOR_PW PRAVNA_APP_PW
echo "Done. LEGAL_DATABASE_URL stays empty until the server uses it (docs/STAGING.md, Otvoreno)."
