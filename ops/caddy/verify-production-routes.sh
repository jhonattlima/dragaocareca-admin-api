#!/usr/bin/env bash
set -Eeuo pipefail

die() { echo "Caddy route smoke: $*" >&2; exit 1; }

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
