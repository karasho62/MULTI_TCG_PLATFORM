#!/bin/sh
# POSIX host wrapper for Ubuntu 24.04 Docker-only NAS hosts (zero host Node.js, zero Docker socket mounts).
# Delegates pg_dump/pg_restore to `backup-runner` (`postgres:15-alpine`) and verification to `verify-runner` (`node:22-alpine`).
set -eu

ENV_FILE="${ENV_FILE:-.env.nas}"
BACKUP_DIR="${BACKUP_DIR:-backups}"
KEEP="${KEEP:-7}"
MAX_AGE_HOURS="${MAX_AGE_HOURS:-26}"
EXPECT_PACKS="${EXPECT_PACKS:-1}"

if [ -L "$ENV_FILE" ] || [ ! -f "$ENV_FILE" ]; then
  echo "NAS_BACKUP_SH_ERROR: env file missing or symlink: $ENV_FILE" >&2
  exit 2
fi

if [ -L "$BACKUP_DIR" ]; then
  echo "NAS_BACKUP_SH_ERROR: backup directory must not be a symlink: $BACKUP_DIR" >&2
  exit 2
fi

SUBCOMMAND="${1:-}"
if [ -z "$SUBCOMMAND" ]; then
  echo "Usage: [ENV_FILE=.env.nas] sh scripts/nas-backup.sh <backup|restore <dump>|list|prune [keep]|verify|reload-nakama>" >&2
  exit 2
fi
shift

compose_cmd() {
  docker compose --env-file "$ENV_FILE" -f docker-compose.yml -f docker-compose.nas.yml "$@"
}

case "$SUBCOMMAND" in
  backup)
    mkdir -p "$BACKUP_DIR"
    chmod 700 "$BACKUP_DIR"
    compose_cmd --profile backup run --rm backup-runner
    ;;
  list)
    if [ ! -d "$BACKUP_DIR" ]; then
      echo "No backups found in $BACKUP_DIR"
      exit 0
    fi
    ls -lt "$BACKUP_DIR"/*.dump 2>/dev/null || echo "No backups found in $BACKUP_DIR"
    ;;
  prune)
    KEEP_COUNT="${1:-$KEEP}"
    case "$KEEP_COUNT" in
      ''|*[!0-9]*|0)
        echo "NAS_BACKUP_SH_ERROR: keep count must be a positive integer >= 1" >&2
        exit 2
        ;;
    esac
    if [ ! -d "$BACKUP_DIR" ]; then
      exit 0
    fi
    set -- "$BACKUP_DIR"/*.dump
    [ -e "$1" ] || exit 0
    ls -1t "$@" | awk -v keep="$KEEP_COUNT" 'NR > keep' | while IFS= read -r old_dump; do
      [ -f "$old_dump" ] || continue
      rm -f -- "$old_dump" "${old_dump}.sha256"
    done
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
    ATTEMPT=0
    while [ "$ATTEMPT" -lt 12 ]; do
      ATTEMPT=$((ATTEMPT + 1))
      if compose_cmd --profile ops run --rm verify-runner \
        --env-file "$ENV_FILE" --health-only --expect-packs "$EXPECT_PACKS" --expect-zero-skipped --max-backup-age-hours "$MAX_AGE_HOURS" --json; then
        exit 0
      fi
      sleep 2
    done
    echo "NAS_BACKUP_SH_ERROR: post-restore verify-runner failed after 12 attempts" >&2
    exit 1
    ;;
  verify)
    compose_cmd --profile ops run --rm verify-runner \
      --env-file "$ENV_FILE" --health-only --expect-packs "$EXPECT_PACKS" --expect-zero-skipped --max-backup-age-hours "$MAX_AGE_HOURS" --json
    ;;
  reload-nakama)
    compose_cmd restart nakama
    compose_cmd --profile ops run --rm verify-runner \
      --env-file "$ENV_FILE" --health-only --expect-packs "$EXPECT_PACKS" --expect-zero-skipped --json
    ;;
  *)
    echo "NAS_BACKUP_SH_ERROR: unknown subcommand '$SUBCOMMAND'" >&2
    exit 2
    ;;
esac
