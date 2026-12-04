import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrateGuildFoundation } from "../database/migrations/guild-foundation";
import { migrateGuildAuth } from "../database/migrations/guild-auth";
import { migrateGuildUploads } from "../database/migrations/guild-uploads";
import {
  submitHealthProof,
  getHealthProof,
  listHealthProofs,
  nextBloodDay,
} from "../guild/health-quests";
import type { GuildPrincipal } from "../guild/auth";
const member: GuildPrincipal = {
  id: "member",
  role: "guilder",
  status: "active",
  sessionId: "fixture",
};
function fixture() {
  const db = new DatabaseSync(":memory:");
  migrateGuildFoundation(db);
  migrateGuildAuth(db);
  migrateGuildUploads(db);
  for (const id of ["member", "other"])
    db.prepare(
      "INSERT INTO guild_members(id,display_name,slug,role,status) VALUES(?,?,?,'guilder','active')",
    ).run(id, id, id);
  return db;
}
function upload(
  db: DatabaseSync,
  id: string,
  purpose: "fruit" | "blood",
  owner = "member",
) {
  db.prepare(
    "INSERT INTO guild_files(id,storage_key,original_name,mime_type,byte_count,sha256,visibility,status,uploaded_by) VALUES(?,?,?,'image/png',1,?,'private','ready',?)",
  ).run(id, id + ".png", id + ".png", "a".repeat(64), owner);
  db.prepare("INSERT INTO guild_uploads(file_id,purpose) VALUES(?,?)").run(
    id,
    purpose,
  );
}
function main() {
  assert.equal(nextBloodDay("2026-08-31"), "2026-11-30");
  assert.equal(nextBloodDay("2023-11-30"), "2024-02-29");
  assert.equal(nextBloodDay("2024-11-30"), "2025-02-28");
  assert.equal(nextBloodDay("not-a-date"), "");
  let db = fixture();
  try {
    upload(db, "fruit-one", "fruit");
    upload(db, "fruit-two", "fruit");
    upload(db, "other-proof", "fruit", "other");
    const day = new Date("2026-10-31T12:00:00Z");
    assert.throws(
      () =>
        submitHealthProof(
          db,
          member,
          "fruit",
          { photo_file_id: "other-proof", shared: false },
          day,
        ),
      /unowned_upload/,
    );
    const first = submitHealthProof(
      db,
      member,
      "fruit",
      { photo_file_id: "fruit-one", shared: false },
      day,
    );
    assert.equal(first.already, false);
    assert.equal(first.xp, 5);
    assert.equal(
      submitHealthProof(
        db,
        member,
        "fruit",
        { photo_file_id: "fruit-one", shared: false },
        day,
      ).already,
      true,
    );
    assert.equal(
      db.prepare("SELECT xp FROM guild_members WHERE id=?").get(member.id)!.xp,
      5,
    );
    const other = { ...member, id: "other" };
    assert.throws(
      () => getHealthProof(db, other, first.id!),
      /proof_unavailable/,
    );
    assert.equal(
      listHealthProofs(db, other, { shared: "true" }).items.length,
      0,
    );
    assert.throws(
      () =>
        submitHealthProof(
          db,
          member,
          "fruit",
          { photo_file_id: "fruit-one", shared: false },
          new Date("2026-11-01T12:00:00Z"),
        ),
      /proof_already_used/,
    );
    submitHealthProof(
      db,
      member,
      "fruit",
      { photo_file_id: "fruit-two", shared: true },
      new Date("2026-11-01T12:00:00Z"),
    );
    assert.equal(
      listHealthProofs(db, other, { shared: "true" }).items.length,
      1,
    );
    upload(db, "blood-one", "blood");
    upload(db, "blood-two", "blood");
    const blood = submitHealthProof(
      db,
      member,
      "blood",
      { photo_file_id: "blood-one", shared: false },
      day,
    );
    assert.equal(blood.next_day, "2027-01-31");
    assert.equal(blood.xp, 75);
    assert.throws(
      () =>
        submitHealthProof(
          db,
          member,
          "blood",
          { photo_file_id: "blood-two", shared: false },
          new Date("2026-11-01T12:00:00Z"),
        ),
      /health_reward_cooldown/,
    );
    const later = submitHealthProof(
      db,
      member,
      "blood",
      { photo_file_id: "blood-two", shared: false },
      new Date("2027-01-31T12:00:00Z"),
    );
    assert.equal(later.already, false);
    assert.equal(
      db.prepare("SELECT xp FROM guild_members WHERE id=?").get(member.id)!.xp,
      160,
    );
    assert.throws(
      () => listHealthProofs(db, { ...member, role: "pending" }, {}),
      /membership_pending/,
    );
  } finally {
    db.close();
  }
  db = fixture();
  try {
    upload(db, "rollback", "fruit");
    db.exec(
      "CREATE TRIGGER fail_health_reward BEFORE UPDATE OF xp ON guild_members BEGIN SELECT RAISE(ABORT,'fixture_health_failure'); END",
    );
    assert.throws(
      () =>
        submitHealthProof(
          db,
          member,
          "fruit",
          { photo_file_id: "rollback", shared: false },
          new Date("2026-10-31T12:00:00Z"),
        ),
      /fixture_health_failure/,
    );
    assert.equal(
      db.prepare("SELECT count(*) n FROM guild_health_submissions").get()!.n,
      0,
    );
    assert.equal(
      db.prepare("SELECT count(*) n FROM guild_xp_ledger").get()!.n,
      0,
    );
    assert.equal(db.prepare("SELECT count(*) n FROM guild_files").get()!.n, 1);
  } finally {
    db.close();
  }
  console.log(
    "Guild health verified: purpose/owner proof checks, private/shared visibility, daily idempotence, source three-calendar-month XP interval and atomic rollback.",
  );
}
main();
