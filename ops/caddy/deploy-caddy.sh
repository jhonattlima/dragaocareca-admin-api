#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="${ADMIN_API_CADDY_RUNTIME_DIR:-/srv/dragaocareca/admin-api-standalone/caddy}"
COMPOSE=(docker compose --project-name dragaocareca-caddy -f "$ROOT/docker-compose.caddy.yml")
LEGACY_CONTAINER=dragaocareca-caddy-1
CURRENT_CONTAINER=dragaocareca-caddy-caddy-1

die() { echo "admin-api caddy: $*" >&2; exit 1; }
ensure_private_network() {
  local helper="$(dirname "$ROOT")/ensure-private-network.sh"
  [[ -f "$helper" ]] || die "missing $helper"
  bash "$helper"
}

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

[[ -f "$ROOT/Caddyfile.production" ]] || die "missing $ROOT/Caddyfile.production"
[[ -f "$ROOT/docker-compose.caddy.yml" ]] || die "missing $ROOT/docker-compose.caddy.yml"
[[ -f "$ROOT/verify-production-routes.sh" ]] || die "missing $ROOT/verify-production-routes.sh"
[[ -f "$ROOT/routes/site.caddy" && -f "$ROOT/routes/guild.caddy" ]] || die "missing default route snippets"
mkdir -p "$ROOT/state"
for app in site guild; do
  [[ -e "$ROOT/state/$app.caddy" ]] || cp "$ROOT/routes/$app.caddy" "$ROOT/state/$app.caddy"
done

resolve_upstream() {
  local app="$1" slot="$2" service container
  case "$app:$slot" in
    site:blue) service=site-v2-blue; container=dragaocareca-site-v2-blue ;;
    site:green) service=site-v2-green; container=dragaocareca-site-v2-green ;;
    site:legacy) service=site-v2; container=dragaocareca-site-v2-1 ;;
    guild:blue) service=guild-v2-blue; container=dragaocareca-guild-v2-blue ;;
    guild:green) service=guild-v2-green; container=dragaocareca-guild-v2-green ;;
    guild:legacy) service=guild-v2; container=dragaocareca-guild-v2-1 ;;
    guild:site-blue) service=site-v2-blue; container=dragaocareca-site-v2-blue ;;
    guild:site-green) service=site-v2-green; container=dragaocareca-site-v2-green ;;
    *) die "unsupported route slot: $app/$slot" ;;
  esac
  printf '%s %s\n' "$service" "$container"
}

assert_healthy() {
  local container="$1" health
  [[ "$(docker inspect --format '{{.State.Running}}' "$container" 2>/dev/null || true)" == true ]] || die "$container is not running"
  health="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$container")"
  [[ "$health" == healthy ]] || die "$container is not healthy ($health)"
}

switch_routes() {
  local site_slot="$1" guild_slot="$2" site_route="$ROOT/state/site.caddy" guild_route="$ROOT/state/guild.caddy"
  local site_backup="$ROOT/state/site.caddy.previous" guild_backup="$ROOT/state/guild.caddy.previous"
  local site_pair guild_pair site_service guild_service site_container guild_container
  site_pair="$(resolve_upstream site "$site_slot")"
  guild_pair="$(resolve_upstream guild "$guild_slot")"
  read -r site_service site_container <<< "$site_pair"
  read -r guild_service guild_container <<< "$guild_pair"
  assert_healthy "$site_container"
  [[ "$guild_container" == "$site_container" ]] || assert_healthy "$guild_container"
  mkdir -p "$ROOT/state"
  exec 9>"$ROOT/state/routes.lock"
  flock -x 9
  cp "$site_route" "$site_backup"
  cp "$guild_route" "$guild_backup"
  printf 'reverse_proxy %s:4321\n' "$site_service" > "$site_route"
  printf 'reverse_proxy %s:4321\n' "$guild_service" > "$guild_route"
  if ! docker exec "$CURRENT_CONTAINER" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile ||
     ! docker exec "$CURRENT_CONTAINER" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile; then
    cp "$site_backup" "$site_route"
    cp "$guild_backup" "$guild_route"
    docker exec "$CURRENT_CONTAINER" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile || true
    die "combined route switch failed; previous Site and Guild upstreams restored"
  fi
  printf 'Site and Guild routes now point to %s:4321 and %s:4321\n' "$site_service" "$guild_service"
}

switch_route() {
  local app="$1" slot="$2" route="$ROOT/state/$app.caddy" backup="$ROOT/state/$app.caddy.previous"
  local pair service container
  pair="$(resolve_upstream "$app" "$slot")"
  read -r service container <<< "$pair"
  assert_healthy "$container"
  mkdir -p "$ROOT/state"
  exec 9>"$ROOT/state/routes.lock"
  flock -x 9
  cp "$route" "$backup"
  printf 'reverse_proxy %s:4321\n' "$service" > "$route"
  if ! docker exec "$CURRENT_CONTAINER" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile ||
     ! docker exec "$CURRENT_CONTAINER" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile; then
    cp "$backup" "$route"
    docker exec "$CURRENT_CONTAINER" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile || true
    die "$app route switch failed; previous upstream restored"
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
    ensure_private_network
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
    bash "$ROOT/verify-production-routes.sh" || die "production route smoke checks failed"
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
  --switch-site-guild)
    [[ $# -eq 2 && "$2" =~ ^(blue|green)$ ]] || die "usage: $0 --switch-site-guild blue|green"
    switch_routes "$2" "site-$2"
    ;;
  --switch-routes)
    [[ $# -eq 3 ]] || die "usage: $0 --switch-routes <site-slot> <guild-slot>"
    switch_routes "$2" "$3"
    ;;
  *)
    die "usage: $0 --validate|--deploy|--rollback|--status|--switch-site blue|green|legacy|--switch-guild blue|green|legacy|--switch-site-guild blue|green|--switch-routes <site-slot> <guild-slot>"
    ;;
esac
