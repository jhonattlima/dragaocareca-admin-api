# Caddy ingress service

This is the versioned owner of the production Caddy routes. Caddy runs in its
own Compose project and container release unit; changing Caddy does not rebuild
or restart the Node API or the legacy shared Compose project. The API repository
owns the Compose definition, Caddyfile, validation, and release workflow. The
ecosystem repository remains documentation-only.

## Ownership transfer

The independent Compose project reuses the `dragaocareca_private` and
`dragaocareca_admin_ui_edge` networks and the `dragaocareca_caddy_data` /
`dragaocareca_caddy_config` volumes. This keeps certificate state and Docker
DNS upstreams intact while moving service lifecycle and source of truth away
from `dragaocareca-deploy`. The existing Caddy container is stopped, not
removed, during cutover; `deploy-caddy.sh --rollback` restores it if health or
public-route smoke checks fail. Keep it available through the rollback window.
The shared networks remain transitional dependencies until each app has an
app-owned network or loopback endpoint.

The current upstreams and public paths are copied from the deployed
`deploy/caddy/Caddyfile.production`. Replacing them with loopback-only service
ports is a later migration after each app exposes a stable, restricted local
endpoint and analytics/Guild/Taverna ownership is resolved.

## Manual operations

The deployment workflow copies only these Caddy files to
`/srv/dragaocareca/admin-api-standalone/caddy`; the host never needs a checked
out Git repository or a secret env file for this configuration.

```bash
ADMIN_API_CADDY_RUNTIME_DIR=/srv/dragaocareca/admin-api-standalone/caddy bash deploy-caddy.sh --validate
ADMIN_API_CADDY_RUNTIME_DIR=/srv/dragaocareca/admin-api-standalone/caddy bash deploy-caddy.sh --status
```

The GitHub workflow uses the same `--validate` and `--deploy` entry points. It
does not invoke the Admin API release workflow or restart API/worker services.
