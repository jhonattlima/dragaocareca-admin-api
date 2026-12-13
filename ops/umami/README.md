# Umami runtime ownership

The Admin API repository owns Umami's PostgreSQL and web containers, Compose
definitions, private runtime settings, maintenance tools, and the manual
production workflow. The workflow uses only this repository. Ownership
migration and restored-copy rehearsal are complete; the public analytics URL,
Caddy upstream, PostgreSQL data path, and service aliases remain unchanged.

## Production state and files

Runtime files live at `/srv/dragaocareca/admin-api-standalone/umami`:

- `ops.env`: non-secret paths and pinned image digests;
- `runtime.env`: private PostgreSQL and Umami settings, mode `0600`;
- production/candidate Compose definitions and `deploy-umami.sh`.

PostgreSQL data remains at `/srv/dragaocareca/data/umami/postgres`. Backups
remain under `/srv/dragaocareca/backups/umami`; candidate restore data uses a
separate directory and isolated Docker network. Stopped legacy containers and
all database/backup paths remain available until the Phase 33 soak completes.

Credentials belong in the VPS runtime file. Provision them securely when
creating a fresh host; do not copy credentials into GitHub artifacts, logs, or
this repository. The production database path must never be shared by two
PostgreSQL writers.

## Operations

Use the Admin API GitHub Actions workflow `Umami service ownership` from
`main`. The protected production environment runs one selected operation per
dispatch and prints status only:

1. `backup` creates a custom-format `pg_dump` and SHA-256 manifest, requiring
   at least 256 MiB free.
2. `candidate-rehearse` restores the backup to a separate PostgreSQL data
   directory and checks Umami's heartbeat on loopback port 13080.
3. `candidate-stop` stops the isolated rehearsal containers while retaining
   their data for investigation.
4. `cutover` requires a checksum-valid backup younger than 24 hours, verifies
   the exact existing bind mount and PostgreSQL major version, then starts the
   API-owned pair on the existing private network. It checks container health,
   heartbeat, and the public analytics script. Failure restarts the retained
   old pair automatically.
5. `rollback` starts the retained old pair without overwriting either database.
   `status` reports container state without displaying environment values.

Do not remove the stopped legacy containers, database directory, candidate
copy, or backup until the Phase 33 soak and exact-retirement gates pass.

## Validation

```bash
bash -n ops/ensure-private-network.sh
bash -n ops/umami/deploy-umami.sh
node --test tests/private-network-bootstrap.test.mjs
```

The workflow also validates production and candidate Compose configurations
with temporary synthetic environment values.
