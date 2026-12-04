import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { guildConsolidationReady } from "./guild-consolidation";

export const GUILD_LEGACY_TOP5_VERSION = "008-guild-legacy-top5";
const sql = `ALTER TABLE guild_top5_entries RENAME TO guild_top5_entries_before_legacy;
CREATE TABLE guild_top5_entries (
 id TEXT PRIMARY KEY NOT NULL,
 member_id TEXT REFERENCES guild_members(id) ON DELETE RESTRICT,
 legacy_id TEXT,
 name TEXT NOT NULL,
 photo_file_id TEXT REFERENCES guild_files(id) ON DELETE RESTRICT,
 photo_url TEXT,
 games TEXT NOT NULL CHECK (games IS NULL OR json_valid(games)),
 created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 legacy_created_at TEXT
);
INSERT INTO guild_top5_entries SELECT * FROM guild_top5_entries_before_legacy;
DROP TABLE guild_top5_entries_before_legacy;
CREATE UNIQUE INDEX guild_top5_legacy_id ON guild_top5_entries(legacy_id) WHERE legacy_id IS NOT NULL AND legacy_id<>'';`;
const checksum = createHash("sha256").update(sql).digest("hex");

export function guildLegacyTop5Ready(db: DatabaseSync) {
  const memberId = db
    .prepare("PRAGMA table_info(guild_top5_entries)")
    .all()
    .find((column) => column.name === "member_id");
  return (
    guildConsolidationReady(db) &&
    memberId?.notnull === 0 &&
    db
      .prepare("SELECT checksum FROM guild_schema_migrations WHERE version=?")
      .get(GUILD_LEGACY_TOP5_VERSION)?.checksum === checksum
  );
}

/** Allows ownerless, read-only legacy Top 5 entries while new writes remain authenticated. */
export function migrateGuildLegacyTop5(db: DatabaseSync) {
  if (!guildConsolidationReady(db))
    throw Error("Guild consolidation migration is required before legacy Top 5");
  db.exec("PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE");
  try {
    const old = db
      .prepare("SELECT checksum FROM guild_schema_migrations WHERE version=?")
      .get(GUILD_LEGACY_TOP5_VERSION);
    if (old) {
      if (!guildLegacyTop5Ready(db))
        throw Error("Legacy Top 5 migration checksum differs");
      db.exec("COMMIT; PRAGMA foreign_keys=ON");
      return { version: GUILD_LEGACY_TOP5_VERSION, applied: false };
    }
    db.exec(sql);
    if (db.prepare("PRAGMA foreign_key_check").all().length)
      throw Error("Legacy Top 5 foreign key check failed");
    db.prepare("INSERT INTO guild_schema_migrations VALUES(?,?,?)").run(
      GUILD_LEGACY_TOP5_VERSION,
      checksum,
      new Date().toISOString(),
    );
    db.exec("COMMIT; PRAGMA foreign_keys=ON");
    return { version: GUILD_LEGACY_TOP5_VERSION, applied: true };
  } catch (error) {
    db.exec("ROLLBACK; PRAGMA foreign_keys=ON");
    throw error;
  }
}
