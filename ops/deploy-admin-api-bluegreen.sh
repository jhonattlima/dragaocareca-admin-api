#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="${ADMIN_API_RUNTIME_DIR:-/srv/dragaocareca/admin-api-standalone}"
COMPOSE=(docker compose --project-name dragaocareca-admin-api --env-file "$ROOT/ops.env" -f "$ROOT/docker-compose.admin-api.yml")
LEGACY_API="${ADMIN_API_LEGACY_CONTAINER:-dragaocareca-api-1}"

die() { echo "admin-api deploy: $*" >&2; exit 1; }
ensure_private_network() {
  [[ -f "$ROOT/ensure-private-network.sh" ]] || die "missing $ROOT/ensure-private-network.sh"
  bash "$ROOT/ensure-private-network.sh"
}
candidate_health() { curl --fail --silent --show-error --max-time 10 "http://127.0.0.1:${ADMIN_API_HTTP_PORT:-13000}/health" >/dev/null; }
ready() { curl --fail --silent --show-error --max-time 10 "http://127.0.0.1:${ADMIN_API_HTTP_PORT:-13000}/ready" >/dev/null; }
cleanup_obsolete() {
  local threshold available active_id active_image old_image old_running
  threshold="${ADMIN_API_CLEANUP_BELOW_BYTES:-5368709120}"
  [[ "$threshold" =~ ^[0-9]+$ ]] || die 'ADMIN_API_CLEANUP_BELOW_BYTES must be an integer byte count'
  ready || die 'active Admin API is not ready; refusing to remove the legacy instance'
  active_id="$("${COMPOSE[@]}" ps -q admin-api | head -n 1)"
  [[ -n "$active_id" ]] || die 'could not identify the active Admin API container'
  [[ "$(docker inspect --format '{{.State.Running}}' "$active_id")" == true ]] || die 'active Admin API container is not running'
  if ! docker inspect "$LEGACY_API" >/dev/null 2>&1; then
    echo "admin-api cleanup: legacy container $LEGACY_API is already absent"
    return 0
  fi
  old_running="$(docker inspect --format '{{.State.Running}}' "$LEGACY_API")"
  [[ "$old_running" == false ]] || die "legacy container $LEGACY_API is still running; refusing cleanup"
  active_image="$(docker inspect --format '{{.Image}}' "$active_id")"
  old_image="$(docker inspect --format '{{.Image}}' "$LEGACY_API")"
  available="$(df -PB1 "$ROOT" | awk 'NR == 2 { print $4 }')"
  [[ "$available" =~ ^[0-9]+$ ]] || die "could not determine free disk space at $ROOT"
  if (( available >= threshold )); then
    echo "admin-api cleanup: skipped; ${available} bytes free (threshold ${threshold})"
    return 0
  fi
  docker rm "$LEGACY_API" >/dev/null
  echo "admin-api cleanup: removed stopped legacy container $LEGACY_API without deleting its mounted data"
  if [[ "$old_image" != "$active_image" && -z "$(docker ps -aq --filter "ancestor=$old_image")" ]]; then
    docker image rm "$old_image" >/dev/null 2>&1 || echo "admin-api cleanup: old image remains because Docker still references it"
  else
    echo "admin-api cleanup: kept the old image because it is shared with the active release or another container"
  fi
}

case "${1:-}" in
  --candidate)
    test -f "$ROOT/ops.env" || die "missing $ROOT/ops.env"
    ensure_private_network
    sed -i 's/^ADMIN_API_DISABLE_BACKGROUND_WORKERS=.*/ADMIN_API_DISABLE_BACKGROUND_WORKERS=true/' "$ROOT/ops.env"
    sed -i 's/^ADMIN_API_NETWORK_ALIAS=.*/ADMIN_API_NETWORK_ALIAS=api-candidate/' "$ROOT/ops.env"
    "${COMPOSE[@]}" up -d --force-recreate
    for _ in $(seq 1 60); do candidate_health && exit 0; sleep 2; done
    "${COMPOSE[@]}" logs --tail=100
    exit 1
    ;;
  --smoke)
    candidate_health
    curl --fail --silent --show-error --max-time 10 "http://127.0.0.1:${ADMIN_API_HTTP_PORT:-13000}/health" >/dev/null
    ;;
  --promote)
    candidate_health || die "candidate is not healthy"
    ensure_private_network
    docker stop "$LEGACY_API" >/dev/null 2>&1 || true
    sed -i 's/^ADMIN_API_DISABLE_BACKGROUND_WORKERS=.*/ADMIN_API_DISABLE_BACKGROUND_WORKERS=false/' "$ROOT/ops.env"
    sed -i 's/^ADMIN_API_NETWORK_ALIAS=.*/ADMIN_API_NETWORK_ALIAS=api/' "$ROOT/ops.env"
    "${COMPOSE[@]}" up -d --force-recreate
    for _ in $(seq 1 60); do ready && break; sleep 2; done
    ready || { "${COMPOSE[@]}" logs --tail=100; exit 1; }
    ;;
  --rollback)
    docker inspect "$LEGACY_API" >/dev/null 2>&1 || die "legacy rollback container $LEGACY_API was retired; deploy the previous immutable release instead"
    ensure_private_network
    "${COMPOSE[@]}" down || true
    docker start "$LEGACY_API" >/dev/null 2>&1 || true
    ;;
  --cleanup-obsolete)
    cleanup_obsolete
    ;;
  *)
    echo "usage: $0 --candidate|--smoke|--promote|--rollback|--cleanup-obsolete" >&2
    exit 64
    ;;
esac
