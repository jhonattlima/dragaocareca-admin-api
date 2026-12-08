import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { guildMemberToolsReady } from "./guild-member-tools";

export const GUILD_DECEMBER_CHARACTERS_VERSION = "010-guild-december-characters";
// Immutable IDs confirmed against the current public roster; names never decide ownership.
export const DECEMBER_CHARACTER_ASSIGNMENTS = [
  { memberId: "snj41hcmt40srr7", character: "seyffert", name: "Seyffert" },
  { memberId: "0477f469521b66f", character: "kandrik", name: "Kandrik" },
] as const;
const checksum = createHash("sha256")
  .update(JSON.stringify({ assignments: DECEMBER_CHARACTER_ASSIGNMENTS, policy: "preserve-custom-portrait-v1" }))
  .digest("hex");

export function guildDecemberCharactersReady(db: DatabaseSync) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE name='guild_schema_migrations'").get()
    && db.prepare("SELECT checksum FROM guild_schema_migrations WHERE version=?")
      .get(GUILD_DECEMBER_CHARACTERS_VERSION)?.checksum === checksum);
}

/** Explicit operator migration only; never called by startup or an HTTP request. */
export function migrateGuildDecemberCharacters(db: DatabaseSync) {
  if (!guildMemberToolsReady(db)) throw Error("Guild migration 009 is required");
  db.exec("BEGIN IMMEDIATE");
  try {
    const previous = db.prepare("SELECT checksum FROM guild_schema_migrations WHERE version=?")
      .get(GUILD_DECEMBER_CHARACTERS_VERSION);
    if (previous) {
      if (previous.checksum !== checksum) throw Error("Guild December characters migration checksum differs");
      db.exec("COMMIT");
      return { version: GUILD_DECEMBER_CHARACTERS_VERSION, applied: false, assigned: [], missing: [] };
    }
    const assigned: string[] = [], missing: string[] = [];
    for (const { memberId, character, name } of DECEMBER_CHARACTER_ASSIGNMENTS) {
      const member = db.prepare("SELECT * FROM guild_members WHERE id=?").get(memberId);
      // Empty/fresh databases have no such accounts. Their admin can assign the new visuals later.
      if (!member) { missing.push(memberId); continue; }
      if (db.prepare("SELECT 1 FROM guild_members WHERE tavern_character=? AND id<>?").get(character, memberId))
        throw Error(`Character ${character} is already assigned to another member`);
      const portrait = `/guild/portraits/${character}.png`;
      const managed = !member.avatar_file_id && (!member.avatar_url
        || member.avatar_url === member.portrait_default
        || /^\/guild\/portraits\/[a-z0-9-]+\.png$/.test(String(member.avatar_url)));
      db.prepare("UPDATE guild_members SET tavern_character=?,portrait_default=?,avatar_url=?,character_name=CASE WHEN character_name IS NULL OR trim(character_name)='' THEN ? ELSE character_name END WHERE id=?")
        .run(character, portrait, managed ? portrait : (member.avatar_url ?? null), name, memberId);
      assigned.push(memberId);
    }
    db.prepare("INSERT INTO guild_schema_migrations(version,checksum,applied_at) VALUES(?,?,?)")
      .run(GUILD_DECEMBER_CHARACTERS_VERSION, checksum, new Date().toISOString());
    if (db.prepare("PRAGMA foreign_key_check").all().length) throw Error("Guild December characters foreign key check failed");
    db.exec("COMMIT");
    return { version: GUILD_DECEMBER_CHARACTERS_VERSION, applied: true, assigned, missing };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
