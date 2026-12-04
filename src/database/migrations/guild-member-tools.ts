import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { guildLegacyTop5Ready } from "./guild-legacy-top5";
import { assignDecemberCharacters } from "../../guild/december-characters";

export const GUILD_MEMBER_TOOLS_VERSION = "009-guild-member-tools";
const sql = `CREATE TABLE guild_member_merges (
  source_id TEXT PRIMARY KEY REFERENCES guild_members(id) ON DELETE RESTRICT,
  target_id TEXT NOT NULL REFERENCES guild_members(id) ON DELETE RESTRICT,
  actor_id TEXT NOT NULL REFERENCES guild_members(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  source_snapshot TEXT NOT NULL CHECK(json_valid(source_snapshot)),
  summary TEXT NOT NULL CHECK(json_valid(summary)),
  CHECK(source_id<>target_id)
);
CREATE INDEX guild_member_merges_target ON guild_member_merges(target_id);
CREATE TABLE guild_xp_achievement_rules (
  minimum_xp INTEGER PRIMARY KEY CHECK(minimum_xp>0),
  achievement_id TEXT NOT NULL UNIQUE REFERENCES guild_achievements(id) ON DELETE RESTRICT
);
CREATE TABLE guild_xp_year_awards (
  year INTEGER PRIMARY KEY CHECK(year>=2026),
  score INTEGER NOT NULL CHECK(score>0),
  winner_ids TEXT NOT NULL CHECK(json_valid(winner_ids)),
  achievement_id TEXT NOT NULL REFERENCES guild_achievements(id) ON DELETE RESTRICT,
  closed_at TEXT NOT NULL
);`;
const checksum = createHash("sha256").update(sql).digest("hex");

export function guildMemberToolsReady(db: DatabaseSync) {
  return Boolean(
    db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE name='guild_schema_migrations'",
      )
      .get() &&
      db
        .prepare("SELECT checksum FROM guild_schema_migrations WHERE version=?")
        .get(GUILD_MEMBER_TOOLS_VERSION)?.checksum === checksum,
  );
}

export function migrateGuildMemberTools(db: DatabaseSync) {
  if (!guildLegacyTop5Ready(db)) throw Error("Guild migration 008 is required");
  db.exec("BEGIN IMMEDIATE");
  try {
    const previous = db
      .prepare("SELECT checksum FROM guild_schema_migrations WHERE version=?")
      .get(GUILD_MEMBER_TOOLS_VERSION);
    if (previous) {
      if (previous.checksum !== checksum)
        throw Error("Guild member tools migration checksum differs");
      db.exec("COMMIT");
      return { version: GUILD_MEMBER_TOOLS_VERSION, applied: false };
    }
    db.exec(sql);
    assignDecemberCharacters(db);
    db.prepare(
      "INSERT INTO guild_schema_migrations(version,checksum,applied_at) VALUES(?,?,?)",
    ).run(GUILD_MEMBER_TOOLS_VERSION, checksum, new Date().toISOString());
    if (db.prepare("PRAGMA foreign_key_check").all().length)
      throw Error("Guild member tools foreign key check failed");
    db.exec("COMMIT");
    return { version: GUILD_MEMBER_TOOLS_VERSION, applied: true };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
