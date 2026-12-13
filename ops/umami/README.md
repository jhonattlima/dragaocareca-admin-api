# Umami runtime ownership

The Admin API repository owns the Umami PostgreSQL and web containers, their
Compose definitions, the private runtime settings template, migration tools,
and the manual production workflow. The workflow never reads or checks out
`dragaocareca-deploy`; it imports the existing env file once, backs up the
existing PostgreSQL data, rehearses a restore in an isolated network, then
cuts over the same persistent data directory. The production analytics URL
and Caddy upstream remain unchanged.

## Production state and files

The runtime files live at `/srv/dragaocareca/admin-api-standalone/umami`:

- `ops.env`: non-secret paths and pinned image digests, initially copied from
  `ops.env.example` only when absent;
- `runtime.env`: private PostgreSQL and Umami settings, mode `0600`;
- both Compose files and `deploy-umami.sh`.

The PostgreSQL data directory remains `/srv/dragaocareca/data/umami/postgres`.
Backups go to `/srv/dragaocareca/backups/umami`. Candidate restore data uses a
separate directory and an isolated Docker network. Nothing removes the source
backup, either database directory, or the stopped legacy containers.

The Umami image digest and PostgreSQL 16 image digest in `ops.env.example`
match the images inspected on the VPS when this plan was prepared. If the VPS
image changes before cutover, update the pins to its exact current digest and
repeat the isolated restore rehearsal.

## Ordered migration

Use the Admin API GitHub Actions workflow `Umami service ownership` from the
`main` branch. Its `production` environment must require approval by an
operator. Each dispatch performs exactly one operation, and the workflow
prints status only; it never displays contents from `runtime.env`.

1. `adopt-env`: copies `/srv/dragaocareca/deploy/secrets/umami.env` to
   `runtime.env` once, without replacing an existing file. This is the only
   transitional read of the old deployment checkout.
2. `backup`: creates a custom-format `pg_dump`, stores a SHA-256 manifest, and
   requires at least 256 MiB free.
3. `candidate-rehearse`: restores that backup into a separate PostgreSQL data
   directory and checks Umami's heartbeat on loopback port 13080. This does
   not create or alter the production private network.
4. Review the workflow output and run `candidate-stop` to stop the rehearsal
   containers. The candidate data remains available for investigation.
5. `cutover`: requires a checksum-valid backup no older than 24 hours, checks
   that the configured PostgreSQL path is the exact existing bind mount and
   major version 16, stops the old pair, starts the API-owned pair on the
   existing `dragaocareca_private` network, then checks container health,
   Umami heartbeat, and the public analytics script route. A failure restores
   the exact old containers automatically.
6. `rollback` can restore the old pair while it remains intact. Keep the old
   containers, old env source, database directory, candidate copy, and backup
   through the 24-hour observation period.

Do not remove the shared Compose project, legacy env source, old containers,
or old deployment repository as part of the Umami cutover. Phase 33 has a
separate retirement step after the observation window and ownership checks.

## Manual local validation

```bash
bash -n ops/ensure-private-network.sh
bash -n ops/umami/deploy-umami.sh
node --test tests/private-network-bootstrap.test.mjs
```

The GitHub validation job also runs `docker compose config --quiet` against
both production and isolated candidate Compose definitions using temporary,
synthetic env files.
