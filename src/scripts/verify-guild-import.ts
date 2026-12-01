import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  importPocketBaseGuild,
  sourceGuildCollections,
} from "../guild/import-pocketbase";
import { migrateGuildFoundation } from "../database/migrations/guild-foundation";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dc-guild-import-test-"));
const sourcePath = path.join(dir, "source.sqlite"),
  targetPath = path.join(dir, "target.sqlite"),
  baselinePath = path.join(dir, "baseline.sqlite");
const sourceStorage = path.join(dir, "source-files"),
  targetStorage = path.join(dir, "target-files");
const source = new DatabaseSync(sourcePath),
  target = new DatabaseSync(targetPath);
const hash = (p: string) =>
  createHash("sha256").update(fs.readFileSync(p)).digest("hex");
try {
  source.exec(
    "CREATE TABLE _collections(id TEXT,name TEXT,type TEXT,fields TEXT)",
  );
  const definitions: Record<string, Record<string, string>> = {
    dc_profiles: {
      display_name: "text",
      slug: "text",
      role: "text",
      status: "text",
      xp: "number",
      support_months: "number",
      support_months_prior: "number",
      phone: "text",
      password: "text",
      tokenKey: "text",
      created: "text",
      updated: "text",
    },
    dc_quest_log: {
      profile_id: "relation",
      quest: "text",
      xp: "number",
      score: "number",
      total: "number",
      answers: "json",
      created: "text",
    },
    dc_game_plays: {
      profile_id: "relation",
      game: "text",
      day: "text",
      state: "json",
      finished: "bool",
      xp: "number",
    },
    dc_achievements: {
      name: "text",
      rarity: "text",
      active: "bool",
      image: "file",
      created: "text",
    },
    dc_fruit_photos: {
      profile_id: "relation",
      day: "text",
      photo: "file",
      shared: "bool",
      created: "text",
    },
    dc_notifications: {
      profile_id: "relation",
      slot: "text",
      title: "text",
      body: "text",
      read: "bool",
      created: "text",
      path: "text",
    },
  };
  for (const name of [...sourceGuildCollections, "dc_login_codes"]) {
    const fields = definitions[name] ?? {};
    source.exec(
      `CREATE TABLE ${name}(id TEXT PRIMARY KEY${Object.keys(fields)
        .map(
          (k) =>
            `,"${k}" ${["number", "bool"].includes(fields[k]!) ? "INTEGER" : "TEXT"}`,
        )
        .join("")})`,
    );
    source
      .prepare("INSERT INTO _collections VALUES(?,?,?,?)")
      .run(
        "collection_" + name,
        name,
        "base",
        JSON.stringify(
          Object.entries(fields).map(([key, type]) => ({
            name: key,
            type,
            ...(type === "relation"
              ? { collectionId: "collection_dc_profiles" }
              : {}),
            ...(type === "file"
              ? { protected: name === "dc_fruit_photos" }
              : {}),
          })),
        ),
      );
  }
  source.exec(`INSERT INTO dc_profiles VALUES('member1','Synthetic member','member-one','guilder','active',10,2,0,'+5511999999999','old-password','old-token','2026-11-24T00:00:00Z','2026-11-24T00:00:00Z');
    INSERT INTO dc_quest_log VALUES('xp1','member1','palavra@2026-11-24',10,1,1,'[]','2026-11-24T00:00:00Z');
    INSERT INTO dc_game_plays VALUES('play1','member1','palavra','2026-11-24','{}',1,10);
    INSERT INTO dc_achievements VALUES('badge1','Badge','Comum',1,'badge.png','2026-11-24T00:00:00Z');
    INSERT INTO dc_fruit_photos VALUES('proof1','member1','2026-11-24','proof.jpg',1,'2026-11-24T00:00:00Z');
    INSERT INTO dc_login_codes VALUES('old-otp');`);
  for (const [collection, id, name] of [
    ["dc_achievements", "badge1", "badge.png"],
    ["dc_fruit_photos", "proof1", "proof.jpg"],
  ]) {
    const folder = path.join(sourceStorage, "collection_" + collection, id!);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, name!), "synthetic-image");
  }
  fs.copyFileSync(sourcePath, baselinePath);
  const baselineHash = hash(baselinePath);
  migrateGuildFoundation(target);
  target.exec(
    "CREATE TABLE episodes(id INTEGER PRIMARY KEY,title TEXT); INSERT INTO episodes VALUES(99,'Preserve this podcast');",
  );
  const options = {
    sourceDatabase: sourcePath,
    sourceStorage,
    targetDatabase: targetPath,
    targetStorage,
  };
  const original = hash(sourcePath);
  const dry = importPocketBaseGuild(options);
  assert.equal(dry.applied, false);
  assert.equal(dry.members, 1);
  assert.equal(dry.expiredLoginChallengesSkipped, 1);
  assert.equal(
    target.prepare("SELECT COUNT(*) n FROM guild_members").get()!.n,
    0,
  );
  assert.equal(fs.existsSync(targetStorage), false);
  const applied = importPocketBaseGuild({
    ...options,
    apply: true,
    expectedSourceSha256: original,
  });
  assert.equal(applied.xp, 10);
  assert.equal(applied.privateFiles, 1);
  assert.equal(applied.files, 2);
  const second = importPocketBaseGuild({ ...options, apply: true });
  assert.equal(second.inserted, 0);
  assert.equal(second.unchanged, applied.inserted);
  assert.equal(hash(sourcePath), original);
  assert.equal(
    target.prepare("SELECT title FROM episodes WHERE id=99").get()!.title,
    "Preserve this podcast",
  );
  for (const table of [
    "guild_sessions",
    "guild_identities",
    "guild_login_challenges",
    "guild_push_deliveries",
  ])
    assert.equal(target.prepare("SELECT COUNT(*) n FROM " + table).get()!.n, 0);
  assert.equal(
    target.prepare("SELECT source_domain FROM guild_xp_ledger").get()!
      .source_domain,
    "game",
  );
  assert.equal(
    target.prepare("SELECT verified_at FROM guild_member_contacts").get()!
      .verified_at,
    null,
  );
  assert.equal(
    target
      .prepare("SELECT COUNT(*) n FROM guild_files WHERE visibility='private'")
      .get()!.n,
    1,
  );
  assert.deepEqual(target.prepare("PRAGMA foreign_key_check").all(), []);
  source.exec(`UPDATE dc_profiles SET support_months=3,updated='2026-12-01T00:00:00Z' WHERE id='member1';
    INSERT INTO dc_notifications VALUES('notification1','member1','2026-11-30@10','Reminder','Equivalent live notification',0,'2026-11-30T10:00:00Z','/membros');
    INSERT INTO dc_notifications VALUES('notification2','member1','2026-11-28@10','Reminder','Missing historical notification',0,'2026-11-28T10:00:00Z','/membros');`);
  target.prepare(
    "INSERT INTO guild_notifications(id,member_id,slot,title,body,read,created_at,path) VALUES(?,?,?,?,?,?,?,?)",
  ).run(
    "live-notification",
    "member1",
    "2026-11-30@10",
    "Reminder",
    "Live notification text must be preserved",
    1,
    "2026-12-01T00:01:00.000Z",
    "/membros",
  );
  const deltaOptions = {
    ...options,
    baselineDatabase: baselinePath,
    expectedBaselineSha256: baselineHash,
    expectedSourceSha256: hash(sourcePath),
  };
  const deltaDry = importPocketBaseGuild(deltaOptions);
  assert.equal(deltaDry.updated, 1);
  assert.equal(deltaDry.reconciled, 1);
  assert.equal(deltaDry.inserted, 1);
  const deltaApplied = importPocketBaseGuild({ ...deltaOptions, apply: true });
  assert.equal(deltaApplied.updated, 1);
  assert.equal(deltaApplied.reconciled, 1);
  assert.equal(deltaApplied.inserted, 1);
  assert.equal(
    target.prepare("SELECT updated_at FROM guild_members WHERE id='member1'").get()!
      .updated_at,
    "2026-12-01T00:00:00.000Z",
  );
  assert.equal(
    target.prepare("SELECT read FROM guild_notifications WHERE id='live-notification'").get()!
      .read,
    1,
  );
  assert.equal(
    target.prepare("SELECT body FROM guild_notifications WHERE id='live-notification'").get()!
      .body,
    "Live notification text must be preserved",
  );
  assert.equal(
    target.prepare("SELECT COUNT(*) n FROM guild_notifications").get()!.n,
    2,
  );
  assert.equal(
    target
      .prepare(
        "SELECT target_id FROM guild_import_map WHERE source_collection='dc_notifications' AND source_id='notification1'",
      )
      .get()!.target_id,
    "live-notification",
  );
  const deltaRepeat = importPocketBaseGuild({ ...deltaOptions, apply: true });
  assert.equal(deltaRepeat.inserted, 0);
  assert.equal(deltaRepeat.reconciled, 0);
  assert.equal(deltaRepeat.updated, 0);
  const file = target
    .prepare("SELECT storage_key FROM guild_files WHERE visibility='private'")
    .get()!;
  fs.writeFileSync(
    path.join(targetStorage, String(file.storage_key)),
    "corrupted",
  );
  assert.throws(
    () => importPocketBaseGuild({ ...options, apply: true }),
    /media conflicts/,
  );
  assert.equal(
    target.prepare("SELECT COUNT(*) n FROM guild_members").get()!.n,
    1,
  );
  target.exec(
    "UPDATE guild_members SET display_name='New live name' WHERE id='member1'",
  );
  assert.throws(
    () => importPocketBaseGuild({ ...options, apply: true }),
    /refusing to overwrite/,
  );
  assert.equal(
    target.prepare("SELECT display_name FROM guild_members").get()!
      .display_name,
    "New live name",
  );
  assert.throws(
    () => importPocketBaseGuild({ ...options, expectedSourceSha256: "wrong" }),
    /hash/,
  );
  console.log(
    "Guild importer verified: dry-run, real transaction, idempotence, original preservation, private proofs, no credentials/OTP/jobs, conflict refusal.",
  );
} finally {
  source.close();
  target.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
