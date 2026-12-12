#!/usr/bin/env bash
set -Eeuo pipefail

die() { echo "Caddy route smoke: $*" >&2; exit 1; }

verify_active_release() {
  local app="$1" route_file="$2" state_file="$3" release_url="$4"
  local target slot sha container health public_sha
  [[ -r "$route_file" ]] || return 0
  target="$(awk '$1 == "reverse_proxy" { print $2; exit }' "$route_file")"
  case "$app:$target" in
    site:site-v2-blue:4321|guild:site-v2-blue:4321) slot=blue; container=dragaocareca-site-v2-blue ;;
    site:site-v2-green:4321|guild:site-v2-green:4321) slot=green; container=dragaocareca-site-v2-green ;;
    guild:guild-v2-blue:4321) slot=blue; container=dragaocareca-guild-v2-blue ;;
    guild:guild-v2-green:4321) slot=green; container=dragaocareca-guild-v2-green ;;
    site:site-v2:4321|guild:guild-v2:4321)
      echo "Caddy route smoke: $app still uses the legacy runtime; active SHA comparison skipped."
      return 0
      ;;
    *) die "Caddy $app route has an unknown upstream: ${target:-missing}" ;;
  esac

  if [[ "$app:$target" == guild:site-v2-*:4321 ]]; then
    state_file="$SITE_ROOT/state/site-v2.env"
  fi
  [[ -r "$state_file" ]] || die "Caddy routes $app to $slot but its promoted release state is missing"
  local recorded_slot recorded_sha
  recorded_slot="$(sed -n 's/^slot=//p' "$state_file")"
  recorded_sha="$(sed -n 's/^sha=//p' "$state_file")"
  [[ "$recorded_slot" == "$slot" ]] || die "Caddy routes $app to $slot, but promoted state records $recorded_slot"
  [[ "$recorded_sha" =~ ^[0-9a-f]{40}$ ]] || die "promoted $app state has no valid release SHA"

  health="$(docker inspect --format '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$container" 2>/dev/null)" || die "could not inspect active $app container $container"
  [[ "$health" == 'running healthy' ]] || die "active $app container $container is not healthy ($health)"
  public_sha="$(curl --fail --silent --show-error --location --max-time 25 -H 'Cache-Control: no-cache' "$release_url" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("sha", ""))')" || die "could not read public $app release identity"
  [[ "$public_sha" == "$recorded_sha" ]] || die "public $app route serves SHA $public_sha, but active $slot state records $recorded_sha"
  echo "Caddy route smoke: $app serves active $slot SHA $public_sha."
}

verify_status() {
  local url="$1" expected="${2:-200}" actual
  actual="$(curl --silent --show-error --location --max-time 25 -o /dev/null -w '%{http_code}' "$url")" || die "request failed for $url"
  [[ "$actual" == "$expected" ]] || die "$url returned HTTP $actual (expected $expected)"
}

verify_redirect() {
  local url="$1" expected="$2" expected_status expected_location headers status location
  expected_status="${expected%% *}"
  expected_location="${expected#* }"
  headers="$(mktemp)"
  status="$(curl --silent --show-error --max-time 25 -D "$headers" -o /dev/null -w '%{http_code}' "$url")" || { rm -f "$headers"; die "request failed for $url"; }
  location="$(awk 'BEGIN{IGNORECASE=1} /^Location:/ {sub(/^[^:]*:[[:space:]]*/, ""); gsub(/\r/, ""); value=$0} END{print value}' "$headers")"
  rm -f "$headers"
  [[ "$status" == "$expected_status" ]] || die "$url returned HTTP $status (expected $expected_status)"
  [[ "$location" == "$expected_location" ]] || die "$url redirected to '$location' (expected '$expected_location')"
}

verify_login_providers() {
  local html
  html="$(curl --fail --silent --show-error --location --max-time 25 https://dragaocareca.com/login)" || die 'could not load the Guild login page'
  [[ "$html" == *'action="/auth/google"'* ]] || die 'Guild login page does not expose the Google sign-in form'
  [[ "$html" == *'action="/auth/telegram"'* ]] || die 'Guild login page does not expose the Telegram sign-in form'
}

# On the VPS, tie the public routes to the promoted slot recorded by each
# app's blue/green deployer. This catches a healthy but stale opposite slot.
CADDY_ROOT="${ADMIN_API_CADDY_RUNTIME_DIR:-/srv/dragaocareca/admin-api-standalone/caddy}"
SITE_ROOT="${SITE_V2_RUNTIME_DIR:-/srv/dragaocareca/site-v2-runtime}"
GUILD_ROOT="${GUILD_RUNTIME_DIR:-/srv/dragaocareca/guild-runtime}"
verify_active_release site "$CADDY_ROOT/state/site.caddy" "$SITE_ROOT/state/site-v2.env" https://dragaocareca.com/.well-known/release.json
verify_active_release guild "$CADDY_ROOT/state/guild.caddy" "$GUILD_ROOT/state/guild.env" https://dragaocareca.com/guilda/.well-known/release.json

# Public site and sibling applications.
verify_status https://dragaocareca.com/
verify_status https://www.dragaocareca.com/
verify_status https://admin.dragaocareca.com/login
verify_status https://api.dragaocareca.com/health
verify_status https://feed.dragaocareca.com/
verify_status https://dragaocareca.com/media/podcast-cover.jpeg
verify_status https://dragaocareca.com/analytics/script.js

# Guild and Taverna entry pages, including the aliases that recently broke.
verify_redirect https://dragaocareca.com/guilda '302 /membros/'
verify_redirect https://dragaocareca.com/taverna '302 /membros/taverna'
verify_status https://dragaocareca.com/guilda/
verify_status https://dragaocareca.com/membros
verify_status https://dragaocareca.com/membros/
verify_status https://dragaocareca.com/login
verify_status https://dragaocareca.com/taverna
verify_status https://dragaocareca.com/membros/taverna

# Callback routes must reach the Guild app and reject an incomplete OAuth return
# with the expected local login redirect, rather than a gateway 404.
verify_redirect https://dragaocareca.com/auth/callback '303 /login?erro=login'
verify_redirect https://dragaocareca.com/auth/telegram/callback '303 /login?erro=telegram'
verify_status https://www.dragaocareca.com/auth/callback
verify_status https://www.dragaocareca.com/auth/telegram/callback
verify_login_providers

printf 'Production route smoke passed: public site, Guild, Taverna, OAuth callbacks, Admin UI, API, feed, media and analytics.\n'
