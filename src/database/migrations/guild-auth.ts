import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { getGuildSchemaState } from "./guild-foundation";

export const GUILD_AUTH_VERSION = "002-guild-member-auth";
const sql = `CREATE TABLE guild_oauth_flows (
  id TEXT PRIMARY KEY NOT NULL,
  provider TEXT NOT NULL CHECK(provider IN ('telegram','google')),
  state_hash TEXT NOT NULL UNIQUE,
  nonce_hash TEXT NOT NULL,
  pkce_challenge TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  claimed_at TEXT,
  CHECK(expires_at>created_at)
);
CREATE INDEX guild_oauth_expiry ON guild_oauth_flows(expires_at);`;
export const guildAuthChecksum = createHash("sha256").update(sql).digest("hex");
export function guildAuthReady(db: DatabaseSync): boolean {
  if (getGuildSchemaState(db) !== "ready") return false;
  const applied = db
    .prepare("SELECT checksum FROM guild_schema_migrations WHERE version=?")
    .get(GUILD_AUTH_VERSION);
  return (
    applied?.checksum === guildAuthChecksum &&
    Boolean(
      db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name='guild_oauth_flows'",
        )
        .get(),
    )
  );
}
export function migrateGuildAuth(db: DatabaseSync) {
  if (getGuildSchemaState(db) !== "ready")
    throw new Error("Guild foundation must be applied before member auth");
  db.exec("BEGIN IMMEDIATE");
  try {
    const applied = db
      .prepare("SELECT checksum FROM guild_schema_migrations WHERE version=?")
      .get(GUILD_AUTH_VERSION);
    if (applied) {
      if (!guildAuthReady(db))
        throw new Error(
          "Guild auth migration differs from the recorded version",
        );
      db.exec("COMMIT");
      return { version: GUILD_AUTH_VERSION, applied: false };
    }
    db.exec(sql);
    db.prepare("INSERT INTO guild_schema_migrations VALUES(?,?,?)").run(
      GUILD_AUTH_VERSION,
      guildAuthChecksum,
      new Date().toISOString(),
    );
    db.exec("COMMIT");
    return { version: GUILD_AUTH_VERSION, applied: true };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
