# Admin API standalone runtime

This Compose file starts only the Admin API HTTP process and its persistent
background worker. It does not start the admin UI, public Site, Guilda,
Taverna or Telegram bot.

The production environment file and data root are explicit host paths and are
never committed. The API and worker use the same immutable image and persistent
data root, but have separate runtime roles and health checks.

Validate configuration without starting services:

```bash
cp ops/.env.example ops/.env
docker compose --env-file ops/.env -f ops/docker-compose.admin-api.yml config --quiet
```

The default host port is `13000` for parallel validation. Public API and feed
gateway routing remains unchanged until the standalone runtime is smoke-tested.
