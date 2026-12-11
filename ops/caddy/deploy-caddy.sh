#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="${ADMIN_API_CADDY_RUNTIME_DIR:-/srv/dragaocareca/admin-api-standalone/caddy}"
COMPOSE=(docker compose --project-name dragaocareca-caddy -f "$ROOT/docker-compose.caddy.yml")
LEGACY_CONTAINER=dragaocareca-caddy-1
CURRENT_CONTAINER=dragaocareca-caddy-caddy-1

die() { echo "admin-api caddy: $*" >&2; exit 1; }

wait_for_healthy() {
  local status attempt
  for attempt in {1..24}; do
    status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' "$CURRENT_CONTAINER")" || die "could not inspect the Caddy container"
    case "$status" in
      healthy) return 0 ;;
      unhealthy)
        docker logs --tail 50 "$CURRENT_CONTAINER" >&2 || true
        die "Caddy health check reported unhealthy"
        ;;
      starting) sleep 5 ;;
      *) die "unexpected Caddy health state: $status" ;;
    esac
  done
  docker logs --tail 50 "$CURRENT_CONTAINER" >&2 || true
  die "Caddy did not become healthy within 120 seconds"
}

[[ -f "$ROOT/Caddyfile.production" ]] || die "missing $ROOT/Caddyfile.production"
[[ -f "$ROOT/docker-compose.caddy.yml" ]] || die "missing $ROOT/docker-compose.caddy.yml"

case "${1:-}" in
  --validate)
    docker run --rm \
      -v "$ROOT/Caddyfile.production:/etc/caddy/Caddyfile:ro" \
      caddy:2.10-alpine@sha256:4c6e91c6ed0e2fa03efd5b44747b625fec79bc9cd06ac5235a779726618e530d caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
    "${COMPOSE[@]}" config --quiet
    ;;
  --deploy)
    "${COMPOSE[@]}" pull caddy
    docker inspect "$LEGACY_CONTAINER" >/dev/null 2>&1 && docker stop "$LEGACY_CONTAINER" >/dev/null || true
    rollback_on_failure() {
      status=$?
      if [[ $status -ne 0 ]]; then
        "${COMPOSE[@]}" down --remove-orphans || true
        docker start "$LEGACY_CONTAINER" >/dev/null 2>&1 || true
      fi
      exit "$status"
    }
    trap rollback_on_failure EXIT
    "${COMPOSE[@]}" up -d --no-deps caddy
    wait_for_healthy
    curl --fail --silent --show-error --max-time 15 https://dragaocareca.com/ -o /dev/null || die "HTTPS smoke failed for site"
    curl --fail --silent --show-error --max-time 15 https://www.dragaocareca.com/ -o /dev/null || die "HTTPS smoke failed for www site"
    curl --fail --silent --show-error --max-time 15 https://admin.dragaocareca.com/login -o /dev/null || die "HTTPS smoke failed for Admin UI"
    curl --fail --silent --show-error --max-time 15 https://api.dragaocareca.com/health -o /dev/null || die "HTTPS smoke failed for API"
    curl --fail --silent --show-error --max-time 15 https://feed.dragaocareca.com/ -o /dev/null || die "HTTPS smoke failed for feed"
    trap - EXIT
    ;;
  --rollback)
    "${COMPOSE[@]}" stop caddy || true
    docker start "$LEGACY_CONTAINER" >/dev/null
    ;;
  --status)
    "${COMPOSE[@]}" ps
    ;;
  *)
    die "usage: $0 --validate|--deploy|--rollback|--status"
    ;;
esac
