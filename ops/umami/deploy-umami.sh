#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="${UMAMI_RUNTIME_DIR:-/srv/dragaocareca/admin-api-standalone/umami}"
OPS_ENV="$ROOT/ops.env"
RUNTIME_ENV="${UMAMI_ENV_FILE:-$ROOT/runtime.env}"
PROD=(docker compose --project-name dragaocareca-umami-api --env-file "$OPS_ENV" -f "$ROOT/docker-compose.umami.yml")
CANDIDATE=(docker compose --project-name dragaocareca-umami-candidate --env-file "$OPS_ENV" -f "$ROOT/docker-compose.candidate.yml")
LEGACY_UMAMI="${UMAMI_LEGACY_APP_CONTAINER:-dragaocareca-umami-1}"
LEGACY_DB="${UMAMI_LEGACY_DB_CONTAINER:-dragaocareca-umami-db-1}"
BACKUP_DIR="${UMAMI_BACKUP_DIR:-/srv/dragaocareca/backups/umami}"
BACKUP_MANIFEST="$BACKUP_DIR/latest-manifest.txt"
PUBLIC_SCRIPT_URL="${UMAMI_PUBLIC_SCRIPT_URL:-https://dragaocareca.com/analytics/script.js}"

die() { echo "Umami migration: $*" >&2; exit 1; }
require_files() {
  [[ -f "$OPS_ENV" && ! -L "$OPS_ENV" ]] || die "missing private runtime settings: $OPS_ENV"
  [[ -f "$RUNTIME_ENV" && ! -L "$RUNTIME_ENV" ]] || die "missing private runtime credentials: $RUNTIME_ENV"
  [[ "$(stat -c '%a' "$RUNTIME_ENV")" == 600 ]] || die "runtime credentials must have mode 0600"
}
ensure_network() {
  local helper="$(dirname "$ROOT")/ensure-private-network.sh"
  [[ -f "$helper" ]] || die "missing private network guard: $helper"
  bash "$helper"
}
compose_value() {
  local key="$1" count value
  count="$(grep -c "^${key}=" "$OPS_ENV" || true)"
  [[ "$count" == 1 ]] || die "expected exactly one $key entry in ops.env"
  value="$(sed -n "s/^${key}=//p" "$OPS_ENV")"
  [[ -n "$value" && "$value" != *'$('* && "$value" != *'`'* ]] || die "invalid $key in ops.env"
  printf '%s' "$value"
}
container_health() {
  docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$1" 2>/dev/null || true
}
wait_healthy() {
  local service="$1" compose_name="$2" id status attempt
  local -n compose_cmd="$compose_name"
  id="$("${compose_cmd[@]}" ps -q "$service" | head -n 1)"
  [[ -n "$id" ]] || die "could not identify $service container"
  for attempt in $(seq 1 60); do
    status="$(container_health "$id")"
    [[ "$status" == healthy ]] && return 0
    [[ "$status" == unhealthy || "$status" == exited || "$status" == dead ]] && die "$service became $status"
    sleep 2
  done
  die "$service did not become healthy within 120 seconds"
}
latest_backup() {
  local filename digest dump
  [[ -f "$BACKUP_MANIFEST" && ! -L "$BACKUP_MANIFEST" ]] || die "no Umami backup manifest is present"
  filename="$(sed -n '1p' "$BACKUP_MANIFEST")"
  digest="$(sed -n '2p' "$BACKUP_MANIFEST")"
  [[ "$filename" =~ ^umami-[0-9]{8}T[0-9]{6}Z\.dump$ ]] || die "invalid backup filename in manifest"
  [[ "$digest" =~ ^[0-9a-f]{64}$ ]] || die "invalid backup checksum in manifest"
  dump="$BACKUP_DIR/$filename"
  [[ -s "$dump" && ! -L "$dump" ]] || die "backup file is missing or empty"
  printf '%s  %s\n' "$digest" "$dump" | sha256sum --check --status || die "backup checksum mismatch"
  printf '%s' "$dump"
}
wait_container_operational() {
  local container="$1" state health attempt
  for attempt in $(seq 1 60); do
    state="$(docker inspect --format '{{.State.Status}}' "$container" 2>/dev/null || true)"
    health="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$container" 2>/dev/null || true)"
    [[ "$health" == healthy ]] && return 0
    [[ -z "$health" && "$state" == running ]] && return 0
    [[ "$health" == unhealthy || "$state" == exited || "$state" == dead ]] && die "$container became $state/$health"
    sleep 2
  done
  die "$container did not become operational within 120 seconds"
}
restore_legacy_pair() {
  docker stop dragaocareca-umami-api-umami-1 >/dev/null 2>&1 || true
  docker stop dragaocareca-umami-api-umami-db-1 >/dev/null 2>&1 || true
  docker start "$LEGACY_DB" >/dev/null
  wait_container_operational "$LEGACY_DB"
  docker start "$LEGACY_UMAMI" >/dev/null
  wait_container_operational "$LEGACY_UMAMI"
  curl --fail --silent --show-error --max-time 20 "$PUBLIC_SCRIPT_URL" >/dev/null || die "legacy Umami was restored but the public analytics route failed"
}
cutover_rollback_trap() {
  local status=$?
  trap - EXIT
  if (( status != 0 )); then
    echo "Umami migration: cutover failed; restoring the exact legacy containers" >&2
    restore_legacy_pair || echo "Umami migration: automatic rollback also failed; inspect both service pairs" >&2
  fi
  exit "$status"
}

case "${1:-}" in
  --validate)
    require_files
    "${PROD[@]}" config --quiet
    "${CANDIDATE[@]}" config --quiet
    ;;
  --adopt-env)
    source_env="${UMAMI_LEGACY_ENV_FILE:-/srv/dragaocareca/deploy/secrets/umami.env}"
    [[ -f "$source_env" && ! -L "$source_env" ]] || die "legacy Umami env file is missing or not a regular file"
    [[ ! -e "$RUNTIME_ENV" ]] || die "refusing to overwrite the app-owned runtime env file"
    mkdir -p "$(dirname "$RUNTIME_ENV")"
    umask 077
    temporary="$(mktemp "${RUNTIME_ENV}.tmp.XXXXXX")"
    trap 'rm -f "$temporary"' EXIT
    cat -- "$source_env" > "$temporary"
    chmod 600 "$temporary"
    ln -- "$temporary" "$RUNTIME_ENV" || die "runtime env file was created concurrently"
    rm -- "$temporary"
    trap - EXIT
    echo "Umami credentials adopted with mode 0600; values were not displayed"
    ;;
  --backup)
    require_files
    [[ "$(docker inspect --format '{{.State.Running}}' "$LEGACY_DB" 2>/dev/null || true)" == true ]] || die "legacy PostgreSQL container is not running"
    mkdir -p "$BACKUP_DIR"
    chmod 700 "$BACKUP_DIR"
    available="$(df -PB1 "$BACKUP_DIR" | awk 'NR == 2 { print $4 }')"
    [[ "$available" =~ ^[0-9]+$ ]] && (( available > 268435456 )) || die "at least 256 MiB free is required for a safe Umami backup"
    stamp="$(date -u +%Y%m%dT%H%M%SZ)"
    dump="$BACKUP_DIR/umami-${stamp}.dump"
    temporary="$dump.tmp"
    trap 'rm -f -- "$temporary"' EXIT
    umask 077
    docker exec "$LEGACY_DB" sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$temporary"
    [[ -s "$temporary" ]] || die "pg_dump produced an empty file"
    mv -- "$temporary" "$dump"
    trap - EXIT
    chmod 600 "$dump"
    digest="$(sha256sum -- "$dump" | awk '{ print $1 }')"
    manifest_tmp="$BACKUP_MANIFEST.tmp"
    printf '%s\n%s\n' "$(basename "$dump")" "$digest" > "$manifest_tmp"
    chmod 600 "$manifest_tmp"
    mv -- "$manifest_tmp" "$BACKUP_MANIFEST"
    echo "Umami backup created and checksummed: $(basename "$dump") ($(stat -c '%s' "$dump") bytes)"
    ;;
  --candidate-rehearse)
    require_files
    backup="$(latest_backup)"
    candidate_data="$(compose_value UMAMI_CANDIDATE_POSTGRES_DATA)"
    production_data="$(compose_value UMAMI_POSTGRES_DATA)"
    [[ "$(realpath -m "$candidate_data")" != "$(realpath -m "$production_data")" ]] || die "candidate database path must be separate from production"
    [[ ! -L "$candidate_data" ]] || die "candidate database path must not be a symlink"
    mkdir -p "$candidate_data"
    [[ -z "$(find "$candidate_data" -mindepth 1 -maxdepth 1 -print -quit)" ]] || die "candidate PostgreSQL data directory is not empty; choose a fresh path"
    [[ -z "$("${CANDIDATE[@]}" ps -aq)" ]] || die "candidate containers already exist; stop them and choose a fresh database path"
    "${CANDIDATE[@]}" up -d umami-db-candidate >/dev/null
    wait_healthy umami-db-candidate CANDIDATE
    "${CANDIDATE[@]}" exec -T umami-db-candidate sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --no-privileges' < "$backup"
    "${CANDIDATE[@]}" up -d umami-candidate >/dev/null
    wait_healthy umami-candidate CANDIDATE
    port="$(compose_value UMAMI_CANDIDATE_PORT)"
    curl --fail --silent --show-error --max-time 15 "http://127.0.0.1:${port}/api/heartbeat" >/dev/null || die "candidate heartbeat failed"
    echo "Restored-copy Umami candidate is healthy on loopback port $port"
    ;;
  --candidate-stop)
    "${CANDIDATE[@]}" stop >/dev/null
    ;;
  --cutover)
    require_files
    ensure_network
    backup="$(latest_backup)"
    backup_stamp="$(basename "$backup" | sed -E 's/^umami-([0-9]{8}T[0-9]{6}Z)\.dump$/\1/')"
    [[ "$backup_stamp" =~ ^([0-9]{4})([0-9]{2})([0-9]{2})T([0-9]{2})([0-9]{2})([0-9]{2})Z$ ]] || die "invalid backup timestamp"
    backup_date="${BASH_REMATCH[1]}-${BASH_REMATCH[2]}-${BASH_REMATCH[3]} ${BASH_REMATCH[4]}:${BASH_REMATCH[5]}:${BASH_REMATCH[6]} UTC"
    backup_epoch="$(date -u -d "$backup_date" +%s 2>/dev/null || true)"
    now_epoch="$(date -u +%s)"
    [[ "$backup_epoch" =~ ^[0-9]+$ ]] && (( now_epoch - backup_epoch >= 0 && now_epoch - backup_epoch <= 86400 )) || die "cutover requires a checksummed backup created within the last 24 hours"
    database_path="$(compose_value UMAMI_POSTGRES_DATA)"
    [[ -d "$database_path" ]] || die "existing PostgreSQL data directory is missing"
    [[ "$(docker inspect --format '{{.State.Running}}' "$LEGACY_DB" 2>/dev/null || true)" == true ]] || die "legacy PostgreSQL is not running"
    database_major="$(docker exec "$LEGACY_DB" cat /var/lib/postgresql/data/PG_VERSION 2>/dev/null || true)"
    [[ "$database_major" == 16 ]] || die "expected PostgreSQL major version 16 data"
    [[ "$(docker inspect --format '{{.State.Running}}' "$LEGACY_UMAMI" 2>/dev/null || true)" == true ]] || die "legacy Umami is not running"
    old_data="$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Source}}{{end}}{{end}}' "$LEGACY_DB")"
    [[ "$(realpath -m "$database_path")" == "$(realpath -m "$old_data")" ]] || die "app-owned database path does not match the inventoried legacy mount"
    "${PROD[@]}" config --quiet
    trap cutover_rollback_trap EXIT
    docker stop "$LEGACY_UMAMI" "$LEGACY_DB" >/dev/null
    "${PROD[@]}" up -d umami-db >/dev/null
    wait_healthy umami-db PROD
    "${PROD[@]}" up -d umami >/dev/null
    wait_healthy umami PROD
    new_umami="$("${PROD[@]}" ps -q umami | head -n 1)"
    docker exec "$new_umami" node -e "fetch('http://127.0.0.1:3000/api/heartbeat').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
    curl --fail --silent --show-error --max-time 20 "$PUBLIC_SCRIPT_URL" >/dev/null
    trap - EXIT
    echo "API-owned Umami is healthy; analytics script route returned successfully; backup retained at $backup"
    ;;
  --rollback)
    [[ "$(docker inspect --format '{{.State.Running}}' "$LEGACY_DB" 2>/dev/null || true)" == false ]] || die "legacy PostgreSQL must exist and be stopped before rollback"
    restore_legacy_pair
    echo "Legacy Umami/PostgreSQL pair restored; app-owned data and backup are preserved"
    ;;
  --status)
    docker inspect --format '{{.Name}} {{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$LEGACY_DB" "$LEGACY_UMAMI" 2>/dev/null || true
    "${PROD[@]}" ps -a
    "${CANDIDATE[@]}" ps -a
    ;;
  *)
    echo "usage: $0 --validate|--adopt-env|--backup|--candidate-rehearse|--candidate-stop|--cutover|--rollback|--status" >&2
    exit 64
    ;;
esac
