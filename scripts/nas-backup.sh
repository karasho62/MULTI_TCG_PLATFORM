#!/bin/sh
# POSIX host wrapper for Ubuntu 24.04 Docker-only NAS hosts (zero host Node.js, zero Docker socket mounts).
# Delegates pg_dump/pg_restore to `backup-runner` (`postgres:15-alpine`) and verification to `verify-runner` (`node:22-alpine`).
set -eu

ENV_FILE="${ENV_FILE:-.env.nas}"
BACKUP_DIR="${BACKUP_DIR:-}"
KEEP="${KEEP:-7}"
MAX_AGE_HOURS="${MAX_AGE_HOURS:-26}"
EXPECT_PACKS="${EXPECT_PACKS:-1}"
if [ -z "${NAKAMA_HTTP_URL:-}" ]; then
  NAKAMA_HTTP_URL="http://nakama:7350"
fi
STUDIO_URL="${STUDIO_URL:-}"
COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-}"
VERIFY_CHECK_METRICS="${VERIFY_CHECK_METRICS:-0}"
VERIFY_RETRY_ATTEMPTS="${VERIFY_RETRY_ATTEMPTS:-12}"
VERIFY_RETRY_DELAY_SEC="${VERIFY_RETRY_DELAY_SEC:-2}"
LOCK_FILE="${LOCK_FILE:-/tmp/tcg-nas-backup.lock}"
FLOCK_BIN="${FLOCK_BIN:-flock}"

if [ -L "$ENV_FILE" ] || [ ! -f "$ENV_FILE" ]; then
  echo "NAS_BACKUP_SH_ERROR: env file missing or symlink: $ENV_FILE" >&2
  exit 2
fi

if [ -z "$BACKUP_DIR" ]; then
  if [ -n "${NAS_BACKUP_DIR:-}" ]; then
    BACKUP_DIR="$NAS_BACKUP_DIR"
  else
    ENV_NAS_BACKUP_DIR="$(awk '
      /^[[:space:]]*(export[[:space:]]+)?NAS_BACKUP_DIR=/ {
        val = $0
        sub(/^[[:space:]]*(export[[:space:]]+)?NAS_BACKUP_DIR=/, "", val)
        sub(/[[:space:]]*$/, "", val)
        sq = sprintf("%c", 39)
        if ((substr(val, 1, 1) == "\"" && substr(val, length(val), 1) == "\"") ||
            (substr(val, 1, 1) == sq && substr(val, length(val), 1) == sq)) {
          val = substr(val, 2, length(val) - 2)
        }
        found = val
      }
      END { printf "%s", found }
    ' "$ENV_FILE")"
    BACKUP_DIR="${ENV_NAS_BACKUP_DIR:-backups}"
  fi
fi

NAS_BACKUP_DIR="$BACKUP_DIR"
export BACKUP_DIR NAS_BACKUP_DIR

if [ -L "$BACKUP_DIR" ]; then
  echo "NAS_BACKUP_SH_ERROR: backup directory must not be a symlink: $BACKUP_DIR" >&2
  exit 2
fi

while [ "$#" -gt 0 ]; do
  case "$1" in
    -p|--project)
      if [ "$#" -lt 2 ] || [ -z "$2" ]; then
        echo "NAS_BACKUP_SH_ERROR: $1 requires a project name" >&2
        exit 2
      fi
      COMPOSE_PROJECT_NAME="$2"
      shift 2
      ;;
    --project=*)
      COMPOSE_PROJECT_NAME="${1#--project=}"
      if [ -z "$COMPOSE_PROJECT_NAME" ]; then
        echo "NAS_BACKUP_SH_ERROR: --project requires a project name" >&2
        exit 2
      fi
      shift
      ;;
    *)
      break
      ;;
  esac
done

SUBCOMMAND="${1:-}"
if [ -z "$SUBCOMMAND" ]; then
  echo "Usage: [ENV_FILE=.env.nas] [COMPOSE_PROJECT_NAME=multi-tcg] sh scripts/nas-backup.sh [--project <name>] <backup|cron-backup [keep]|restore <dump>|list|prune [keep]|verify|reload-nakama>" >&2
  exit 2
fi
shift

compose_cmd() {
  NAS_BACKUP_DIR="$BACKUP_DIR"
  export NAS_BACKUP_DIR
  if [ -n "$COMPOSE_PROJECT_NAME" ]; then
    docker compose -p "$COMPOSE_PROJECT_NAME" --env-file "$ENV_FILE" -f docker-compose.yml -f docker-compose.nas.yml "$@"
  else
    docker compose --env-file "$ENV_FILE" -f docker-compose.yml -f docker-compose.nas.yml "$@"
  fi
}

ensure_live_service() {
  SERVICE_NAME="$1"
  SERVICE_CID="$(compose_cmd ps -q "$SERVICE_NAME" 2>/dev/null || true)"
  if [ -z "$SERVICE_CID" ]; then
    echo "NAS_BACKUP_SH_ERROR: service '$SERVICE_NAME' is not running in this Compose project (COMPOSE_PROJECT_NAME='${COMPOSE_PROJECT_NAME:-default}'). Pass --project <name> or set COMPOSE_PROJECT_NAME in $ENV_FILE." >&2
    exit 1
  fi
}

run_verify_runner() {
  INCLUDE_BACKUP_AGE="${1:-1}"
  set -- --profile ops run --rm -e "NAKAMA_HTTP_URL=$NAKAMA_HTTP_URL"
  if [ -n "$STUDIO_URL" ]; then
    set -- "$@" -e "STUDIO_URL=$STUDIO_URL"
  fi
  set -- "$@" verify-runner --env-file "$ENV_FILE" --health-only --expect-packs "$EXPECT_PACKS" --expect-zero-skipped
  if [ -n "$STUDIO_URL" ] || [ "$VERIFY_CHECK_METRICS" = "1" ]; then
    set -- "$@" --check-metrics
  fi
  if [ "$INCLUDE_BACKUP_AGE" = "1" ]; then
    set -- "$@" --max-backup-age-hours "$MAX_AGE_HOURS"
  fi
  compose_cmd "$@" --json
}

wait_verify_runner() {
  INCLUDE_BACKUP_AGE="${1:-1}"
  ATTEMPT=0
  while [ "$ATTEMPT" -lt "$VERIFY_RETRY_ATTEMPTS" ]; do
    ATTEMPT=$((ATTEMPT + 1))
    if run_verify_runner "$INCLUDE_BACKUP_AGE"; then
      return 0
    fi
    if [ "$ATTEMPT" -lt "$VERIFY_RETRY_ATTEMPTS" ] && [ "$VERIFY_RETRY_DELAY_SEC" -gt 0 ]; then
      sleep "$VERIFY_RETRY_DELAY_SEC"
    fi
  done
  echo "NAS_BACKUP_SH_ERROR: verify-runner failed after $VERIFY_RETRY_ATTEMPTS attempts" >&2
  return 1
}

do_backup() {
  ensure_live_service postgres
  mkdir -p "$BACKUP_DIR"
  chmod 700 "$BACKUP_DIR"
  compose_cmd --profile backup run --rm backup-runner
}

do_prune() {
  KEEP_COUNT="${1:-$KEEP}"
  case "$KEEP_COUNT" in
    ''|*[!0-9]*|0)
      echo "NAS_BACKUP_SH_ERROR: keep count must be a positive integer >= 1" >&2
      exit 2
      ;;
  esac
  if [ ! -d "$BACKUP_DIR" ]; then
    return 0
  fi
  (
    for dump_file in "$BACKUP_DIR"/*.dump; do
      [ -f "$dump_file" ] && [ ! -L "$dump_file" ] || continue
      base_name="$(basename "$dump_file")"
      case "$base_name" in
        .*) continue ;;
      esac
      mtime="$(stat -c '%Y' "$dump_file" 2>/dev/null || stat -f '%m' "$dump_file" 2>/dev/null || printf '0')"
      case "$mtime" in
        ''|*[!0-9]*) mtime=0 ;;
      esac
      printf '%s:%s\0' "$mtime" "$dump_file"
    done
  ) | sort -z -t: -k1,1nr -k2,2r | xargs -0 /bin/sh -c '
    keep="$1"
    shift
    idx=0
    for entry in "$@"; do
      idx=$((idx + 1))
      if [ "$idx" -gt "$keep" ]; then
        old_dump="${entry#*:}"
        [ -f "$old_dump" ] || continue
        rm -f -- "$old_dump" "${old_dump}.sha256"
      fi
    done
  ' _ "$KEEP_COUNT"
}

case "$SUBCOMMAND" in
  backup)
    do_backup
    ;;
  cron-backup)
    KEEP_ARG="${1:-$KEEP}"
    if [ "${CRON_BACKUP_LOCKED:-0}" != "1" ] && command -v "$FLOCK_BIN" >/dev/null 2>&1; then
      if [ -L "$LOCK_FILE" ]; then
        echo "NAS_BACKUP_SH_ERROR: lock file must not be a symlink: $LOCK_FILE" >&2
        exit 2
      fi
      CRON_BACKUP_LOCKED=1 export CRON_BACKUP_LOCKED
      if [ -n "$COMPOSE_PROJECT_NAME" ]; then
        exec "$FLOCK_BIN" -n "$LOCK_FILE" /bin/sh "$0" --project "$COMPOSE_PROJECT_NAME" cron-backup "$KEEP_ARG"
      else
        exec "$FLOCK_BIN" -n "$LOCK_FILE" /bin/sh "$0" cron-backup "$KEEP_ARG"
      fi
    fi
    do_backup
    do_prune "$KEEP_ARG"
    ;;
  list)
    if [ ! -d "$BACKUP_DIR" ]; then
      echo "No backups found in $BACKUP_DIR"
      exit 0
    fi
    ls -lt "$BACKUP_DIR"/*.dump 2>/dev/null || echo "No backups found in $BACKUP_DIR"
    ;;
  prune)
    do_prune "${1:-$KEEP}"
    ;;
  restore)
    TARGET="${1:-}"
    if [ -z "$TARGET" ] || [ -L "$TARGET" ] || [ ! -f "$TARGET" ]; then
      echo "NAS_BACKUP_SH_ERROR: valid backup .dump file required" >&2
      exit 2
    fi
    if [ -L "${TARGET}.sha256" ] || [ ! -f "${TARGET}.sha256" ]; then
      echo "NAS_BACKUP_SH_ERROR: missing or symlinked checksum file: ${TARGET}.sha256" >&2
      exit 2
    fi
    ensure_live_service postgres
    ensure_live_service nakama
    TARGET_DIR="$(dirname "$TARGET")"
    TARGET_BASE="$(basename "$TARGET")"
    (cd "$TARGET_DIR" && sha256sum -c "${TARGET_BASE}.sha256")
    compose_cmd stop nakama
    RESTORE_EXIT=0
    compose_cmd --profile backup run --rm -T backup-runner \
      "pg_restore --clean --if-exists --no-owner -U postgres -d nakama" < "$TARGET" || RESTORE_EXIT=$?
    compose_cmd start nakama || RESTORE_EXIT=$?
    if [ "$RESTORE_EXIT" -ne 0 ]; then
      exit "$RESTORE_EXIT"
    fi
    wait_verify_runner 1 || exit 1
    ;;
  verify)
    ensure_live_service nakama
    run_verify_runner 1
    ;;
  reload-nakama)
    ensure_live_service nakama
    compose_cmd restart nakama
    wait_verify_runner 0 || exit 1
    ;;
  *)
    echo "NAS_BACKUP_SH_ERROR: unknown subcommand '$SUBCOMMAND'" >&2
    exit 2
    ;;
esac
