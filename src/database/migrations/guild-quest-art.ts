import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { guildUploadsReady } from "./guild-uploads";
export const GUILD_QUEST_ART_VERSION = "004-guild-quest-art-purpose";
const sql = `CREATE TABLE guild_uploads_expanded (
 file_id TEXT PRIMARY KEY NOT NULL REFERENCES guild_files(id) ON DELETE RESTRICT,
 purpose TEXT NOT NULL CHECK(purpose IN ('avatar','top5','achievement','film','fruit','blood','manual','quest')),
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT INTO guild_uploads_expanded(file_id,purpose,created_at) SELECT file_id,purpose,created_at FROM guild_uploads;
DROP TABLE guild_uploads;
ALTER TABLE guild_uploads_expanded RENAME TO guild_uploads;`;
const checksum = createHash("sha256").update(sql).digest("hex");
export function guildQuestArtReady(db: DatabaseSync) {
  return (
    guildUploadsReady(db) &&
    db
      .prepare("SELECT checksum FROM guild_schema_migrations WHERE version=?")
      .get(GUILD_QUEST_ART_VERSION)?.checksum === checksum
  );
}
export function migrateGuildQuestArt(db: DatabaseSync) {
  if (!guildUploadsReady(db))
    throw new Error(
      "Upload ownership migration is required before quest artwork",
    );
  db.exec("BEGIN IMMEDIATE");
  try {
    if (
      db
        .prepare("SELECT 1 FROM guild_schema_migrations WHERE version=?")
        .get(GUILD_QUEST_ART_VERSION)
    ) {
      if (!guildQuestArtReady(db))
        throw new Error("Quest art migration checksum differs");
      db.exec("COMMIT");
      return { version: GUILD_QUEST_ART_VERSION, applied: false };
    }
    db.exec(sql);
    db.prepare("INSERT INTO guild_schema_migrations VALUES(?,?,?)").run(
      GUILD_QUEST_ART_VERSION,
      checksum,
      new Date().toISOString(),
    );
    db.exec("COMMIT");
    return { version: GUILD_QUEST_ART_VERSION, applied: true };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
