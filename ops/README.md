# Admin API standalone runtime

This Compose file starts only the Admin API combined process. It serves HTTP
and owns the persistent background workers in the same `node dist/server.js`
process, matching the current production topology. It does not start the admin
UI, public Site, Guilda, Taverna or Telegram bot.

The production environment file and data root are explicit host paths and are
never committed. `dist/worker.js` remains available for isolated CI smoke
testing, but must not be started alongside this compose until a separately
planned worker migration prevents duplicate job acquisition.

The blue-green adapter starts a candidate with background workers disabled,
smoke-tests it, then stops the legacy combined container and promotes the
candidate as the sole `api` alias on the private Caddy network before enabling
workers. This prevents two combined runtimes from acquiring the same jobs.

## Independent CI/CD

`.github/workflows/admin-api-release.yml` is owned by this repository. It does
not read or invoke `dragaocareca-deploy`. The workflow publishes its own
immutable GHCR image, transfers only the Compose file and deploy adapter to
`/srv/dragaocareca/admin-api-standalone`, and performs the candidate smoke and
promotion over SSH. The VPS connection uses the production environment secrets
`VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY`, and `VPS_KNOWN_HOSTS`; registry access
uses the ephemeral `github.token`, so no legacy `GHCR_READ_TOKEN` is required.

SSH deploy steps use bounded connection timeouts, retries, and keep-alives to
avoid treating a transient VPS/network outage as an unbounded deployment hang.

## Caddy ingress

The independently released Caddy container and canonical route configuration
are owned under `ops/caddy/`. `.github/workflows/caddy-service.yml` validates
those files on pull requests and deploys only the Caddy service after changes
reach `main`; it does not rebuild or restart the Admin API. The initial
ownership transfer preserves the existing Docker networks and certificate
volumes so the currently deployed upstreams and TLS state remain available.
See [`caddy/README.md`](caddy/README.md) for the transition contract.

Validate configuration without starting services:

```bash
cp ops/.env.example ops/.env
docker compose --env-file ops/.env -f ops/docker-compose.admin-api.yml config --quiet
```

The default host port is `13000` for parallel validation. Public API and feed
gateway routing remains unchanged until the standalone runtime is smoke-tested.
