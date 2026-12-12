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

The deployment workflow copies only these Caddy files and route snippets to
`/srv/dragaocareca/admin-api-standalone/caddy`; the host never needs a checked
out Git repository or a secret env file for this configuration.

```bash
ADMIN_API_CADDY_RUNTIME_DIR=/srv/dragaocareca/admin-api-standalone/caddy bash deploy-caddy.sh --validate
ADMIN_API_CADDY_RUNTIME_DIR=/srv/dragaocareca/admin-api-standalone/caddy bash deploy-caddy.sh --status
```

The GitHub workflow uses the same `--validate` and `--deploy` entry points. It
does not invoke the Admin API release workflow or restart API/worker services.

## Canonical-domain route contract

`dragaocareca.com` remains the public listener. `/guilda` redirects to the
Guild namespace at `/membros`. Site and Guild paths use one Site V2 Astro
runtime and are promoted together; their route snippets point to the same
blue/green service after integration. The old Guild runtime remains a valid
`guild-v2` rollback target until its separate container is intentionally
retired. The Taverna page lives at `/membros/taverna`; its static files remain
under `/taverna/*` on the unified Site/Guild app, while `/taverna-ws/*` is the
same-origin WebSocket path proxied to the independent
`dragaocareca_taverna` network. Feed, API, Admin UI,
media, and analytics retain their existing hosts and routes.

The versioned defaults are `routes/site.caddy` and `routes/guild.caddy`. On
first deploy, `deploy-caddy.sh` copies these to the persistent, host-mounted
`state/site.caddy` and `state/guild.caddy` files. Later API/Caddy releases copy
only defaults and never overwrite live state. Site V2 and Guild adapters use only
the allowlisted route commands below. Both acquire `state/routes.lock`, validate
the complete active Caddyfile, reload Caddy, and restore the previous snippet
if validation or reload fails. `legacy` targets are available for rollback to
the containers that are currently serving the production routes: `site-v2` and
`guild-v2` on `dragaocareca_private`.

The Caddy release script reloads the mounted Caddyfile after copying it, even
when Compose reuses the existing container. It then runs
`verify-production-routes.sh` against the public URLs. The smoke checks require
successful responses from the Site, `/login`, `/membros`, Taverna, Admin UI,
API, feed, media and analytics; verify the `/guilda` and `/taverna` redirects;
and confirm both OAuth callback paths reach the Guild app and return its
expected login error redirect when called without OAuth state. The login page
must also render both Google and Telegram sign-in forms. This catches routing
regressions that Caddy syntax validation alone cannot detect, without creating
OAuth flow records or modifying member data. On the VPS, it also compares each
public release SHA and Caddy upstream against the promoted blue/green slot state,
so a healthy but stale opposite slot cannot pass as the current release. The
unified release uses `--switch-site-guild blue|green` to validate both target
containers and update both route snippets under one lock/reload. The legacy
`--switch-site` and `--switch-guild` commands remain for recovery operations.

```bash
deploy-caddy.sh --switch-site blue|green|legacy
deploy-caddy.sh --switch-guild blue|green
deploy-caddy.sh --switch-site-guild blue|green
deploy-caddy.sh --switch-routes <site-slot> <guild-slot>
```

Never edit the active Caddyfile from an application release workflow. The
application workflow validates its candidate and requests an allowlisted slot
switch through this API-owned interface. Both apps use a common GitHub Actions
concurrency group and the server-side lock, then compare the live public
`/.well-known/release.json` identity to the immutable build SHA.

The root aliases `/guilda` and `/taverna` use an explicit `*` matcher in their
`redir` directives because a slash-prefixed first argument is parsed as an
optional path matcher. The Caddy workflow adapts the config to JSON and asserts
that those exact paths return the intended `Location` values; syntax validation
alone would not catch a valid but semantically incorrect redirect.
