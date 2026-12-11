import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrateGuildFoundation } from "../database/migrations/guild-foundation";
import { migrateGuildAuth } from "../database/migrations/guild-auth";
import { migrateGuildUploads } from "../database/migrations/guild-uploads";
import { migrateGuildQuestArt } from "../database/migrations/guild-quest-art";
import { migrateGuildAccountLinks } from "../database/migrations/guild-account-links";
import { migrateGuildTavern } from "../database/migrations/guild-tavern";
import { migrateGuildConsolidation } from "../database/migrations/guild-consolidation";
import { migrateGuildLegacyTop5 } from "../database/migrations/guild-legacy-top5";
import { migrateGuildMemberTools } from "../database/migrations/guild-member-tools";
import { DECEMBER_CHARACTER_ASSIGNMENTS, guildDecemberCharactersReady, migrateGuildDecemberCharacters } from "../database/migrations/guild-december-characters";
import { issueGuildSession, authenticateGuildSession, type GuildAuthSettings } from "../guild/auth";
import { issueTavernTicket, redeemTavernTicket } from "../guild/tavern";

/** In-memory fixtures only; no configuration/bootstrap/provider imports. Included in the member-tools CI gate. */
export function verifyGuildDecemberCharacters() {
  const db = new DatabaseSync(":memory:");
  try {
    for (const migrate of [migrateGuildFoundation, migrateGuildAuth, migrateGuildUploads, migrateGuildQuestArt,
      migrateGuildAccountLinks, migrateGuildTavern, migrateGuildConsolidation, migrateGuildLegacyTop5]) migrate(db);
    assert.equal(guildDecemberCharactersReady(db), false);
    assert.throws(() => migrateGuildDecemberCharacters(db), /009 is required/);
    migrateGuildMemberTools(db);
    const [seyffert, kandrik] = DECEMBER_CHARACTER_ASSIGNMENTS;
    const add = db.prepare("INSERT INTO guild_members(id,display_name,slug,role,status,xp,bio,tavern_character,portrait_default,avatar_url) VALUES(?,?,?,'guilder','active',123,'Preserve biography',?,?,?)");
    add.run(seyffert.memberId, "Changed display name", "fixture-seyffert", "are", "/guild/portraits/are.png", "/guild/portraits/are.png");
    add.run(kandrik.memberId, "Another display name", "fixture-kandrik", null, null, "https://example.test/custom-avatar.png");
    add.run("otherfixture001", "Unrelated", "fixture-other", "kandrik", null, null);
    const original = db.prepare("SELECT * FROM guild_members ORDER BY id").all();
    assert.throws(() => migrateGuildDecemberCharacters(db), /already assigned/);
    assert.equal(guildDecemberCharactersReady(db), false);
    assert.deepEqual(db.prepare("SELECT * FROM guild_members ORDER BY id").all(), original, "conflict rolls back the first assignment too");
    db.prepare("UPDATE guild_members SET tavern_character=NULL WHERE id='otherfixture001'").run();
    const before = db.prepare("SELECT id,display_name,slug,role,status,xp,bio FROM guild_members ORDER BY id").all();
    assert.deepEqual(migrateGuildDecemberCharacters(db).assigned, [seyffert.memberId, kandrik.memberId]);
    assert.equal(guildDecemberCharactersReady(db), true);
    assert.deepEqual(db.prepare("SELECT id,display_name,slug,role,status,xp,bio FROM guild_members ORDER BY id").all(), before);
    assert.equal(db.prepare("SELECT avatar_url FROM guild_members WHERE id=?").get(seyffert.memberId)!.avatar_url, "/guild/portraits/seyffert.png");
    assert.equal(db.prepare("SELECT avatar_url FROM guild_members WHERE id=?").get(kandrik.memberId)!.avatar_url, "https://example.test/custom-avatar.png");
    const settings: GuildAuthSettings = { allowedOrigins: [], sessionSeconds: 3600, google: { clientId: "", clientSecret: "" }, telegram: { clientId: "", clientSecret: "" } };
    for (const assignment of DECEMBER_CHARACTER_ASSIGNMENTS) {
      const session = issueGuildSession(db, assignment.memberId, settings);
      const principal = authenticateGuildSession(db, "Bearer " + session.token);
      const ticket = issueTavernTicket(db, principal);
      assert.equal(redeemTavernTicket(db, { ticket: ticket.ticket }).traveler.characterId, assignment.character);
    }
    db.prepare("UPDATE guild_members SET avatar_url='https://example.test/later-choice.png' WHERE id=?").run(seyffert.memberId);
    assert.equal(migrateGuildDecemberCharacters(db).applied, false);
    assert.equal(db.prepare("SELECT avatar_url FROM guild_members WHERE id=?").get(seyffert.memberId)!.avatar_url, "https://example.test/later-choice.png");
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    console.log("December characters: immutable ownership, conflict rollback, custom portraits, preserved profiles, tickets and idempotence passed.");
  } finally { db.close(); }
}
