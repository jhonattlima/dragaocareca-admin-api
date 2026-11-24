# PocketBase Guild import and public-site integration

2026-11-24. Importer and V2 read adapters implemented; actual snapshot rehearsed in an isolated target. Production application is tracked separately in the ecosystem execution record.

## Contracts and scope

- `/v1/guild/public/members` now returns explicit public character/name/slug, role label, host flag, public avatar and support tenure. Dates/contacts remain private. Tenure is computed server-side from inclusive, overlap-merged periods plus prior balance using the current Brasília calendar date; the old cached total is not treated as timeless truth.
- Achievement and film images use uploaded public file IDs where available; external image URLs remain bounded to HTTP(S). `/v1/guild/public/files/:fileId` serves ready public JPEG/PNG/WebP files only, rejects private/missing/symlink/traversal targets, sets nosniff and cross-origin resource policy for the public website.
- `/v1/guild/public/wiki-scrolls` returns paginated released snapshots only. An undiscovered scroll never becomes public because a snapshot column happens to contain JSON. Wiki place labels/routes remain editorial data in V2.
- Ten Guild GETs are now documented. Games remain catalog-only. Login, member mutation, XP awards/reversals, push jobs and Taverna writes are not activated by the import.

## Storage

`GUILD_STORAGE_ROOT` defaults to a sibling of media under `generated/guild`: production `/app/data/generated/guild`, already covered by the generated volume. This directory is outside the public `/media` tree. Files and directory use600/700 permissions. Private attachments are never exposed through public metadata or routes, even if their original submission has `shared=true`. No generic arbitrary-path download endpoint exists.

## Explicit CLI

```sh
npm run import:guild -- \
  --source-db /absolute/offline-backup/data.db \
  --source-storage /absolute/offline-backup/storage \
  --target-db /absolute/isolated-copy.sqlite \
  --target-storage /absolute/private-guild-storage \
  --expected-source-sha256 APPROVED_SNAPSHOT_SHA256
```

Default is dry-run: read-only target, in-memory cloned Guild schema/data, full transformation/integrity/XP validation, no target files created. Add `--apply` only to apply the same plan after validation. The schema must already match `001-guild-foundation`; this command never runs app startup or providers.

Source database is copied to a restricted temporary directory and opened read-only; original files are preserved. Source and target cannot coincide; storage overlap and symlinks are rejected. Outstanding source WAL is refused: provide a consistent offline backup. All source collections must be mapped or explicitly excluded, preventing silent loss after upstream schema additions.

Collection mapping follows the central proposal: original IDs preserved; deterministic collision handling for merged health/audit collections; open-ended support dates normalized to NULL; relation IDs remapped; files get hash-verified generated storage IDs. Contacts are split out but are **not asserted verified**, and no login identities/sessions are fabricated. Guild achievement catalog scope remains guild unless a reviewed classification explicitly says otherwise; origin game XP entries are classified independently.

The importer deliberately excludes PB superusers/internal config, credentials/tokenKey, active sessions, transient login codes and auxiliary request logs. Historical notifications stay historical. Existing leases are not resumed. No hooks, seeds, old rating conversions or XP grants run. Previously zeroed revoked entries stay as observed; no fabricated reversal history.

An import map per source collection/ID and fingerprint makes retries a no-op. Existing unmapped rows, changed source records, changed imported columns or conflicting media cause refusal rather than overwriting live state. No `INSERT OR REPLACE`, blanket DELETE or UPDATE of podcast data is used. All SQL records commit in one transaction after an in-memory rehearsal and file verification; FKs are deferred only within that transaction. On ordinary failure, newly copied files are removed; abrupt process termination can leave unreferenced files requiring explicit reconciliation, never blind deletion of live media.

## Verified snapshot

Source file now located at `E:\Jhonatt\Downloads\Telegram Desktop\backup-db\data.db`; SHA256 remains `f993da6f853dec56e431f0e8dfd54857d6addd304c1bc51a773c0aaffe520047`. Storage is the sibling `Telegram Desktop\storage` directory. No real backup, records, contacts or media are tracked in Git.

- 4,137 business rows transformed; one transient login-code row skipped.
- 42 members, 56 distinct contacts, 6,720 XP reconciled per member and in total.
- Source cached support total888 recorded in the aggregate report; live computed tenure is date-dependent.
- 60 local media:17 public,43 private. PB `.attrs` are not new media.
- 4,253 destination records planned plus import-map rows. Actual isolated application passed; reapplication inserted0 and recognized4,253 unchanged records.

`npm run verify:guild-import` uses synthetic SQLite/files to verify no-write dry-run, original preservation, repeatability, private proofs, auth/job exclusion, media conflicts and refusal to overwrite live changes. `npm run verify:guild-foundation` additionally checks public image authorization and unpublished wiki snapshots. A production run must first back up and compare non-Guild records and retain the source/hash/manifest outside Git. Do not restore the whole shared SQLite as Guild rollback after new podcast writes.
