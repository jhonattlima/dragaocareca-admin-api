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

Validate configuration without starting services:

```bash
cp ops/.env.example ops/.env
docker compose --env-file ops/.env -f ops/docker-compose.admin-api.yml config --quiet
```

The default host port is `13000` for parallel validation. Public API and feed
gateway routing remains unchanged until the standalone runtime is smoke-tested.
