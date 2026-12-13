#!/usr/bin/env bash
set -Eeuo pipefail

network_name="${ADMIN_API_PRIVATE_NETWORK_NAME:-dragaocareca_private}"
docker_bin="${DOCKER_BIN:-docker}"

die() { echo "private network bootstrap: $*" >&2; exit 1; }

[[ "$network_name" =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]] || die "invalid Docker network name"
command -v "$docker_bin" >/dev/null 2>&1 || die "Docker CLI not found"
"$docker_bin" info >/dev/null 2>&1 || die "Docker daemon is unavailable"

if "$docker_bin" network inspect "$network_name" >/dev/null 2>&1; then
  driver="$("$docker_bin" network inspect --format '{{.Driver}}' "$network_name")" || die "could not inspect existing network"
  [[ "$driver" == bridge ]] || die "existing network has unexpected driver '$driver'; leaving it unchanged"
  exit 0
fi

existing="$("$docker_bin" network ls --filter "name=^${network_name}$" --format '{{.Name}}')" || die "could not list Docker networks"
[[ -z "$existing" ]] || die "network exists but cannot be inspected; refusing to replace it"

if "$docker_bin" network create --driver bridge "$network_name" >/dev/null 2>&1; then
  exit 0
fi

# A concurrent app release may have created the network after the list above.
"$docker_bin" network inspect "$network_name" >/dev/null 2>&1 || die "network creation failed"
driver="$("$docker_bin" network inspect --format '{{.Driver}}' "$network_name")" || die "could not inspect concurrently created network"
[[ "$driver" == bridge ]] || die "concurrently created network has unexpected driver '$driver'"
