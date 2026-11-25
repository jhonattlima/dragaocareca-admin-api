import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { guildQuestArtReady } from "./guild-quest-art";
export const GUILD_ACCOUNT_LINK_VERSION = "005-guild-account-links";
const sql = `CREATE TABLE guild_oauth_links (
 flow_id TEXT PRIMARY KEY NOT NULL REFERENCES guild_oauth_flows(id) ON DELETE CASCADE,
 member_id TEXT NOT NULL REFERENCES guild_members(id) ON DELETE RESTRICT,
 session_id TEXT NOT NULL REFERENCES guild_sessions(id) ON DELETE RESTRICT
);`;
const checksum = createHash("sha256").update(sql).digest("hex");
export function guildAccountLinksReady(db: DatabaseSync) {
  return (
    guildQuestArtReady(db) &&
    db
      .prepare("SELECT checksum FROM guild_schema_migrations WHERE version=?")
      .get(GUILD_ACCOUNT_LINK_VERSION)?.checksum === checksum
  );
}
export function migrateGuildAccountLinks(db: DatabaseSync) {
  if (!guildQuestArtReady(db))
    throw Error("Quest artwork migration is required before account links");
  db.exec("BEGIN IMMEDIATE");
  try {
    const old = db
      .prepare("SELECT checksum FROM guild_schema_migrations WHERE version=?")
      .get(GUILD_ACCOUNT_LINK_VERSION);
    if (old) {
      if (!guildAccountLinksReady(db))
        throw Error("Account link migration checksum differs");
      db.exec("COMMIT");
      return { version: GUILD_ACCOUNT_LINK_VERSION, applied: false };
    }
    db.exec(sql);
    db.prepare("INSERT INTO guild_schema_migrations VALUES(?,?,?)").run(
      GUILD_ACCOUNT_LINK_VERSION,
      checksum,
      new Date().toISOString(),
    );
    db.exec("COMMIT");
    return { version: GUILD_ACCOUNT_LINK_VERSION, applied: true };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
