import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { guildAuthReady } from "./guild-auth";
export const GUILD_UPLOAD_VERSION = "003-guild-upload-ownership";
const sql = `CREATE TABLE guild_uploads (
 file_id TEXT PRIMARY KEY NOT NULL REFERENCES guild_files(id) ON DELETE RESTRICT,
 purpose TEXT NOT NULL CHECK(purpose IN ('avatar','top5','achievement','film','fruit','blood','manual')),
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX guild_files_uploader ON guild_files(uploaded_by);`;
const checksum = createHash("sha256").update(sql).digest("hex");
export function guildUploadsReady(db: DatabaseSync) {
  if (!guildAuthReady(db)) return false;
  return (
    db
      .prepare("SELECT checksum FROM guild_schema_migrations WHERE version=?")
      .get(GUILD_UPLOAD_VERSION)?.checksum === checksum &&
    Boolean(
      db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name='guild_uploads'",
        )
        .get(),
    )
  );
}
export function migrateGuildUploads(db: DatabaseSync) {
  if (!guildAuthReady(db))
    throw new Error("Guild auth must be migrated before uploads");
  db.exec("BEGIN IMMEDIATE");
  try {
    if (
      db
        .prepare("SELECT 1 FROM guild_schema_migrations WHERE version=?")
        .get(GUILD_UPLOAD_VERSION)
    ) {
      if (!guildUploadsReady(db))
        throw new Error("Guild uploads differ from recorded migration");
      db.exec("COMMIT");
      return { version: GUILD_UPLOAD_VERSION, applied: false };
    }
    db.exec(sql);
    db.prepare("INSERT INTO guild_schema_migrations VALUES(?,?,?)").run(
      GUILD_UPLOAD_VERSION,
      checksum,
      new Date().toISOString(),
    );
    db.exec("COMMIT");
    return { version: GUILD_UPLOAD_VERSION, applied: true };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
