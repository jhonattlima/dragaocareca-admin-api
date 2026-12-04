import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { guildAccountLinksReady } from "./guild-account-links";
export const GUILD_TAVERN_VERSION = "006-guild-tavern-auth";
const sql = `CREATE TABLE guild_tavern_tickets (
 token_hash TEXT PRIMARY KEY NOT NULL,
 member_id TEXT NOT NULL REFERENCES guild_members(id) ON DELETE RESTRICT,
 session_id TEXT NOT NULL REFERENCES guild_sessions(id) ON DELETE RESTRICT,
 expires_at TEXT NOT NULL,
 used_at TEXT
);
CREATE INDEX guild_tavern_ticket_expiry ON guild_tavern_tickets(expires_at);
CREATE TABLE guild_tavern_connections (
 token_hash TEXT PRIMARY KEY NOT NULL,
 member_id TEXT NOT NULL REFERENCES guild_members(id) ON DELETE RESTRICT,
 session_id TEXT NOT NULL REFERENCES guild_sessions(id) ON DELETE RESTRICT,
 expires_at TEXT NOT NULL
);
CREATE INDEX guild_tavern_connection_expiry ON guild_tavern_connections(expires_at);
CREATE TABLE guild_tavern_ingress_nonces (
 nonce TEXT PRIMARY KEY NOT NULL,
 expires_at TEXT NOT NULL
);`;
const checksum = createHash("sha256").update(sql).digest("hex");
export function guildTavernReady(db: DatabaseSync) {
  return (
    guildAccountLinksReady(db) &&
    db
      .prepare("SELECT checksum FROM guild_schema_migrations WHERE version=?")
      .get(GUILD_TAVERN_VERSION)?.checksum === checksum
  );
}
export function migrateGuildTavern(db: DatabaseSync) {
  if (!guildAccountLinksReady(db))
    throw Error("Account links migration is required before Taverna auth");
  db.exec("BEGIN IMMEDIATE");
  try {
    const old = db
      .prepare("SELECT checksum FROM guild_schema_migrations WHERE version=?")
      .get(GUILD_TAVERN_VERSION);
    if (old) {
      if (!guildTavernReady(db))
        throw Error("Taverna auth migration checksum differs");
      db.exec("COMMIT");
      return { version: GUILD_TAVERN_VERSION, applied: false };
    }
    db.exec(sql);
    db.prepare("INSERT INTO guild_schema_migrations VALUES(?,?,?)").run(
      GUILD_TAVERN_VERSION,
      checksum,
      new Date().toISOString(),
    );
    db.exec("COMMIT");
    return { version: GUILD_TAVERN_VERSION, applied: true };
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
