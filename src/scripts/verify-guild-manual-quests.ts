import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrateGuildFoundation } from "../database/migrations/guild-foundation";
import { migrateGuildAuth } from "../database/migrations/guild-auth";
import { migrateGuildUploads } from "../database/migrations/guild-uploads";
import {
  migrateGuildQuestArt,
  guildQuestArtReady,
} from "../database/migrations/guild-quest-art";
import {
  saveManualQuest,
  submitManualQuest,
  revokeManualQuest,
  listManualQuests,
  manualCycle,
} from "../guild/manual-quests";
import type { GuildPrincipal } from "../guild/auth";
const member: GuildPrincipal = {
    id: "member",
    role: "guilder",
    status: "active",
    sessionId: "fixture",
  },
  admin = { ...member, id: "admin", role: "admin" };
const now = Date.parse("2026-11-25T12:00:00Z");
function fixture() {
  const db = new DatabaseSync(":memory:");
  migrateGuildFoundation(db);
  migrateGuildAuth(db);
  migrateGuildUploads(db);
  for (const id of ["member", "admin", "tele"])
    db.prepare(
      "INSERT INTO guild_members(id,display_name,slug,role,status) VALUES(?,?,?,?,?)",
    ).run(
      id,
      id,
      id,
      id === "admin" ? "admin" : id === "tele" ? "teleouvinte" : "guilder",
      "active",
    );
  return db;
}
const definition = {
  title: "Fixture quest",
  description: "Write a fixture report",
  proof: "text",
  audience: "all",
  repeat: "once",
  interval_hours: 24,
  xp: 30,
  published: true,
  starts_at: "",
  ends_at: "",
};
function main() {
  let db = fixture();
  try {
    db.prepare(
      "INSERT INTO guild_files(id,storage_key,original_name,mime_type,byte_count,sha256,visibility,status,uploaded_by) VALUES('existing-file','fixture.png','fixture.png','image/png',1,?,'public','ready','admin')",
    ).run("a".repeat(64));
    db.exec(
      "INSERT INTO guild_uploads(file_id,purpose) VALUES('existing-file','avatar'); CREATE TABLE guild_uploads_expanded(blocked TEXT)",
    );
    assert.throws(() => migrateGuildQuestArt(db), /already exists/);
    assert.equal(
      db
        .prepare(
          "SELECT purpose FROM guild_uploads WHERE file_id='existing-file'",
        )
        .get()!.purpose,
      "avatar",
    );
    assert.equal(guildQuestArtReady(db), false);
    db.exec("DROP TABLE guild_uploads_expanded");
    assert.equal(migrateGuildQuestArt(db).applied, true);
    assert.equal(migrateGuildQuestArt(db).applied, false);
    assert.equal(guildQuestArtReady(db), true);
    assert.equal(
      db
        .prepare(
          "SELECT purpose FROM guild_uploads WHERE file_id='existing-file'",
        )
        .get()!.purpose,
      "avatar",
    );
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.throws(
      () => saveManualQuest(db, member, definition),
      /guild_admin_required/,
    );
    const quest = saveManualQuest(db, admin, definition);
    assert.throws(
      () => submitManualQuest(db, member, { quest: quest.id, text: "" }, now),
      /proof_required/,
    );
    const submitted = submitManualQuest(
      db,
      member,
      { quest: quest.id, text: "Fixture proof text" },
      now,
    );
    assert.equal(submitted.xp, 30);
    assert.equal(
      db.prepare("SELECT xp FROM guild_members WHERE id='member'").get()!.xp,
      30,
    );
    assert.throws(
      () =>
        submitManualQuest(
          db,
          member,
          { quest: quest.id, text: "Duplicate" },
          now + 1,
        ),
      /quest_already_submitted/,
    );
    assert.throws(
      () =>
        revokeManualQuest(db, member, String(submitted.id), {
          reason: "Not an admin",
        }),
      /guild_admin_required/,
    );
    assert.equal(
      revokeManualQuest(db, admin, String(submitted.id), {
        reason: "Fixture reason",
      }).already,
      false,
    );
    assert.equal(
      revokeManualQuest(db, admin, String(submitted.id), {
        reason: "Same retry",
      }).already,
      true,
    );
    assert.equal(
      db.prepare("SELECT xp FROM guild_members WHERE id='member'").get()!.xp,
      0,
    );
    assert.equal(
      db.prepare("SELECT count(*) n FROM guild_xp_ledger").get()!.n,
      2,
    );
    assert.equal(
      db.prepare("SELECT SUM(delta_xp) n FROM guild_xp_ledger").get()!.n,
      0,
    );
    assert.equal(
      db
        .prepare(
          "SELECT delta_xp FROM guild_xp_ledger WHERE reversal_of IS NULL",
        )
        .get()!.delta_xp,
      30,
    );
    assert.throws(
      () =>
        submitManualQuest(
          db,
          member,
          { quest: quest.id, text: "Revoked period is still used" },
          now + 2,
        ),
      /quest_already_submitted/,
    );
    const gated = saveManualQuest(db, admin, {
      ...definition,
      title: "Guilders only",
      audience: "guilder",
    });
    assert.throws(
      () =>
        submitManualQuest(
          db,
          { ...member, id: "tele", role: "teleouvinte" },
          { quest: gated.id, text: "Forbidden" },
          now,
        ),
      /quest_unavailable/,
    );
    const future = saveManualQuest(db, admin, {
      ...definition,
      title: "Future",
      starts_at: "2027-01-01T00:00:00Z",
    });
    assert.equal(
      listManualQuests(db, member, 100, 0, now).items.some(
        (row) => row.id === future.id,
      ),
      false,
    );
  } finally {
    db.close();
  }
  db = fixture();
  try {
    migrateGuildQuestArt(db);
    const interval = saveManualQuest(db, admin, {
      ...definition,
      repeat: "interval",
      interval_hours: 1,
      xp: 10,
    });
    submitManualQuest(db, member, { quest: interval.id, text: "First" }, now);
    assert.throws(
      () =>
        submitManualQuest(
          db,
          member,
          { quest: interval.id, text: "Too soon" },
          now + 1800000,
        ),
      /quest_interval/,
    );
    submitManualQuest(
      db,
      member,
      { quest: interval.id, text: "Next interval" },
      now + 3600000,
    );
    assert.equal(
      db.prepare("SELECT xp FROM guild_members WHERE id='member'").get()!.xp,
      20,
    );
    assert.notEqual(
      manualCycle("daily", Date.parse("2026-11-25T02:59:00Z")),
      manualCycle("daily", Date.parse("2026-11-25T03:00:00Z")),
    );
  } finally {
    db.close();
  }
  console.log(
    "Guild manual quests verified: additive purpose migration rollback/idempotence, proof/audience/date/cycle rules, once-only grants and immutable idempotent reversals without negative saldo.",
  );
}
main();
