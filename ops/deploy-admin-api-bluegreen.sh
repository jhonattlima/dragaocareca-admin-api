#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="${ADMIN_API_RUNTIME_DIR:-/srv/dragaocareca/admin-api-standalone}"
COMPOSE=(docker compose --project-name dragaocareca-admin-api --env-file "$ROOT/ops.env" -f "$ROOT/docker-compose.admin-api.yml")
LEGACY_API="${ADMIN_API_LEGACY_CONTAINER:-dragaocareca-api-1}"

die() { echo "admin-api deploy: $*" >&2; exit 1; }
candidate_health() { curl --fail --silent --show-error --max-time 10 "http://127.0.0.1:${ADMIN_API_HTTP_PORT:-13000}/health" >/dev/null; }
ready() { curl --fail --silent --show-error --max-time 10 "http://127.0.0.1:${ADMIN_API_HTTP_PORT:-13000}/ready" >/dev/null; }

case "${1:-}" in
  --candidate)
    test -f "$ROOT/ops.env" || die "missing $ROOT/ops.env"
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
    docker stop "$LEGACY_API" >/dev/null 2>&1 || true
    sed -i 's/^ADMIN_API_DISABLE_BACKGROUND_WORKERS=.*/ADMIN_API_DISABLE_BACKGROUND_WORKERS=false/' "$ROOT/ops.env"
    sed -i 's/^ADMIN_API_NETWORK_ALIAS=.*/ADMIN_API_NETWORK_ALIAS=api/' "$ROOT/ops.env"
    "${COMPOSE[@]}" up -d --force-recreate
    for _ in $(seq 1 60); do ready && break; sleep 2; done
    ready || { "${COMPOSE[@]}" logs --tail=100; exit 1; }
    ;;
  --rollback)
    "${COMPOSE[@]}" down || true
    docker start "$LEGACY_API" >/dev/null 2>&1 || true
    ;;
  *)
    echo "usage: $0 --candidate|--smoke|--promote|--rollback" >&2
    exit 64
    ;;
esac
