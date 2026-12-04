import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { guildTavernReady } from "./guild-tavern";
export const GUILD_CONSOLIDATION_VERSION = "007-guild-auth-consolidation";
const sql = `ALTER TABLE guild_oauth_flows ADD COLUMN link_member_id TEXT REFERENCES guild_members(id) ON DELETE RESTRICT;
ALTER TABLE guild_oauth_flows ADD COLUMN link_session_id TEXT REFERENCES guild_sessions(id) ON DELETE RESTRICT CHECK((link_member_id IS NULL)=(link_session_id IS NULL));
UPDATE guild_oauth_flows SET link_member_id=(SELECT member_id FROM guild_oauth_links WHERE flow_id=guild_oauth_flows.id),link_session_id=(SELECT session_id FROM guild_oauth_links WHERE flow_id=guild_oauth_flows.id);
CREATE TABLE guild_tavern_access (
 kind TEXT NOT NULL CHECK(kind IN ('ticket','connection')),
 token_hash TEXT NOT NULL,
 member_id TEXT NOT NULL REFERENCES guild_members(id) ON DELETE RESTRICT,
 session_id TEXT NOT NULL REFERENCES guild_sessions(id) ON DELETE RESTRICT,
 expires_at TEXT NOT NULL,
 used_at TEXT,
 PRIMARY KEY(kind,token_hash),
 CHECK(kind='ticket' OR used_at IS NULL)
);
INSERT INTO guild_tavern_access(kind,token_hash,member_id,session_id,expires_at,used_at) SELECT 'ticket',token_hash,member_id,session_id,expires_at,used_at FROM guild_tavern_tickets;
INSERT INTO guild_tavern_access(kind,token_hash,member_id,session_id,expires_at,used_at) SELECT 'connection',token_hash,member_id,session_id,expires_at,NULL FROM guild_tavern_connections;
CREATE INDEX guild_tavern_access_expiry ON guild_tavern_access(expires_at);
CREATE INDEX guild_tavern_access_member ON guild_tavern_access(member_id,kind,used_at);
DROP TABLE guild_oauth_links;
DROP TABLE guild_tavern_tickets;
DROP TABLE guild_tavern_connections;
ALTER TABLE guild_push_subscriptions ADD COLUMN origin TEXT;
ALTER TABLE guild_push_subscriptions ADD COLUMN registered_at TEXT;
ALTER TABLE guild_push_deliveries ADD COLUMN lease_token TEXT;`;
const checksum = createHash("sha256").update(sql).digest("hex");
export function guildConsolidationReady(db: DatabaseSync) {
  return (
    guildTavernReady(db) &&
    db
      .prepare("SELECT checksum FROM guild_schema_migrations WHERE version=?")
      .get(GUILD_CONSOLIDATION_VERSION)?.checksum === checksum &&
    Boolean(
      db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name='guild_tavern_access'",
        )
        .get(),
    )
  );
}
export function migrateGuildConsolidation(db: DatabaseSync) {
  if (!guildTavernReady(db))
    throw Error("Taverna auth migration is required before consolidation");
  db.exec("BEGIN IMMEDIATE");
  try {
    const old = db
      .prepare("SELECT checksum FROM guild_schema_migrations WHERE version=?")
      .get(GUILD_CONSOLIDATION_VERSION);
    if (old) {
      if (!guildConsolidationReady(db))
        throw Error("Consolidation migration checksum differs");
      db.exec("COMMIT");
      return { version: GUILD_CONSOLIDATION_VERSION, applied: false };
    }
    db.exec(sql);
    if (db.prepare("PRAGMA foreign_key_check").all().length)
      throw Error("Consolidation foreign key check failed");
    db.prepare("INSERT INTO guild_schema_migrations VALUES(?,?,?)").run(
      GUILD_CONSOLIDATION_VERSION,
      checksum,
      new Date().toISOString(),
    );
    db.exec("COMMIT");
    return { version: GUILD_CONSOLIDATION_VERSION, applied: true };
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
