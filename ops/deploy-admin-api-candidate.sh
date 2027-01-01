#!/usr/bin/env bash
set -Eeuo pipefail

ROOT=/srv/dragaocareca/admin-api-standalone

read -r GHCR_TOKEN
read -r CLOUDFLARE_ACCOUNT_ID_B64
read -r CLOUDFLARE_API_TOKEN_B64
read -r GITHUB_REPOSITORY_OWNER
read -r GITHUB_SHA

cf_account_id="$(printf '%s' "$CLOUDFLARE_ACCOUNT_ID_B64" | base64 --decode)"
cf_api_token="$(printf '%s' "$CLOUDFLARE_API_TOKEN_B64" | base64 --decode)"
unset CLOUDFLARE_ACCOUNT_ID_B64 CLOUDFLARE_API_TOKEN_B64

IMAGE="ghcr.io/${GITHUB_REPOSITORY_OWNER}/dragaocareca-admin-api:${GITHUB_SHA}"
printf '%s' "$GHCR_TOKEN" | docker login ghcr.io --username github-actions --password-stdin >/dev/null
unset GHCR_TOKEN
docker pull "$IMAGE" >/dev/null
DIGEST="$(docker image inspect --format '{{index .RepoDigests 0}}' "$IMAGE")"

test -f "$ROOT/ops.env" || { echo "Missing $ROOT/ops.env; create it once with production paths" >&2; exit 1; }
if [[ -n "$cf_account_id" || -n "$cf_api_token" ]]; then
  runtime_env_file="$(sed -n 's/^ADMIN_API_ENV_FILE=//p' "$ROOT/ops.env" | tail -1)"
  [[ -n "$runtime_env_file" ]] || { echo "ADMIN_API_ENV_FILE is not configured in ops.env" >&2; exit 1; }
  [[ "$runtime_env_file" = /* ]] || runtime_env_file="$ROOT/$runtime_env_file"
  CLOUDFLARE_RUNTIME_ENV_FILE="$runtime_env_file" \
    CLOUDFLARE_ACCOUNT_ID="$cf_account_id" \
    CLOUDFLARE_API_TOKEN="$cf_api_token" \
    python3 "$ROOT/configure-cloudflare-runtime-env.py"
else
  python3 "$ROOT/configure-cloudflare-runtime-env.py"
fi

grep -q '^ADMIN_API_IMAGE=' "$ROOT/ops.env" || echo 'ADMIN_API_IMAGE=' >> "$ROOT/ops.env"
sed -i "s#^ADMIN_API_IMAGE=.*#ADMIN_API_IMAGE=$DIGEST#" "$ROOT/ops.env"
chmod +x "$ROOT/deploy-admin-api-bluegreen.sh"
ADMIN_API_RUNTIME_DIR="$ROOT" "$ROOT/deploy-admin-api-bluegreen.sh" --candidate
docker logout ghcr.io >/dev/null || true
