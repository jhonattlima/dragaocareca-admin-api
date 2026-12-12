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

reload_active_config() {
  docker exec "$CURRENT_CONTAINER" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile || die "active Caddyfile validation failed"
  docker exec "$CURRENT_CONTAINER" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile || die "active Caddy config reload failed"
}

verify_root_redirect() {
  local source="$1" destination="$2" actual expected
  expected="302 https://dragaocareca.com$destination"
  actual="$(curl --silent --show-error --output /dev/null --write-out '%{http_code} %{redirect_url}' "https://dragaocareca.com$source")" || die "HTTPS redirect smoke failed for $source"
  [[ "$actual" == "$expected" ]] || die "unexpected redirect for $source: expected '$expected', got '$actual'"
}

[[ -f "$ROOT/Caddyfile.production" ]] || die "missing $ROOT/Caddyfile.production"
[[ -f "$ROOT/docker-compose.caddy.yml" ]] || die "missing $ROOT/docker-compose.caddy.yml"
[[ -f "$ROOT/routes/site.caddy" && -f "$ROOT/routes/guild.caddy" ]] || die "missing default route snippets"
mkdir -p "$ROOT/state"
for app in site guild; do
  [[ -e "$ROOT/state/$app.caddy" ]] || cp "$ROOT/routes/$app.caddy" "$ROOT/state/$app.caddy"
done

switch_route() {
  local app="$1" slot="$2" service container route backup
  case "$app:$slot" in
    site:blue) service=site-v2-blue; container=dragaocareca-site-v2-blue; route="$ROOT/state/site.caddy" ;;
    site:green) service=site-v2-green; container=dragaocareca-site-v2-green; route="$ROOT/state/site.caddy" ;;
    site:legacy) service=site-v2; container=dragaocareca-site-v2-1; route="$ROOT/state/site.caddy" ;;
    guild:blue) service=guild-v2-blue; container=dragaocareca-guild-v2-blue; route="$ROOT/state/guild.caddy" ;;
    guild:green) service=guild-v2-green; container=dragaocareca-guild-v2-green; route="$ROOT/state/guild.caddy" ;;
    guild:legacy) service=guild-v2; container=dragaocareca-guild-v2-1; route="$ROOT/state/guild.caddy" ;;
    *) die "unsupported route slot: $app/$slot" ;;
  esac
  [[ "$(docker inspect --format '{{.State.Running}}' "$container" 2>/dev/null || true)" == true ]] || die "$container is not running"
  local health
  health="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$container")"
  [[ "$health" == healthy ]] || die "$container is not healthy ($health)"
  mkdir -p "$ROOT/state"
  exec 9>"$ROOT/state/routes.lock"
  flock -x 9
  backup="$ROOT/state/$(basename "$route").previous"
  cp "$route" "$backup"
  printf 'reverse_proxy %s:4321\n' "$service" > "$route"
  if ! docker exec "$CURRENT_CONTAINER" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile ||
     ! docker exec "$CURRENT_CONTAINER" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile; then
    cp "$backup" "$route"
    docker exec "$CURRENT_CONTAINER" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile || true
    die "route switch failed; previous upstream restored"
  fi
  printf '%s route now points to %s:4321\n' "$app" "$service"
}

case "${1:-}" in
  --validate)
    docker run --rm \
      -v "$ROOT/Caddyfile.production:/etc/caddy/Caddyfile:ro" \
      -v "$ROOT/state:/etc/caddy/state:ro" \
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
    reload_active_config
    curl --fail --silent --show-error --max-time 15 https://dragaocareca.com/ -o /dev/null || die "HTTPS smoke failed for site"
    curl --fail --silent --show-error --max-time 15 https://www.dragaocareca.com/ -o /dev/null || die "HTTPS smoke failed for www site"
    curl --fail --silent --show-error --max-time 15 https://admin.dragaocareca.com/login -o /dev/null || die "HTTPS smoke failed for Admin UI"
    curl --fail --silent --show-error --max-time 15 https://api.dragaocareca.com/health -o /dev/null || die "HTTPS smoke failed for API"
    curl --fail --silent --show-error --max-time 15 https://feed.dragaocareca.com/ -o /dev/null || die "HTTPS smoke failed for feed"
    verify_root_redirect /guilda /membros/
    verify_root_redirect /taverna /membros/taverna
    trap - EXIT
    ;;
  --rollback)
    "${COMPOSE[@]}" stop caddy || true
    docker start "$LEGACY_CONTAINER" >/dev/null
    ;;
  --status)
    "${COMPOSE[@]}" ps
    ;;
  --switch-site)
    [[ $# -eq 2 ]] || die "usage: $0 --switch-site blue|green|legacy"
    switch_route site "$2"
    ;;
  --switch-guild)
    [[ $# -eq 2 ]] || die "usage: $0 --switch-guild blue|green|legacy"
    switch_route guild "$2"
    ;;
  *)
    die "usage: $0 --validate|--deploy|--rollback|--status|--switch-site blue|green|legacy|--switch-guild blue|green|legacy"
    ;;
esac
