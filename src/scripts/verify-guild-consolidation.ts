import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrateGuildFoundation } from "../database/migrations/guild-foundation";
import { migrateGuildAuth } from "../database/migrations/guild-auth";
import { migrateGuildUploads } from "../database/migrations/guild-uploads";
import { migrateGuildQuestArt } from "../database/migrations/guild-quest-art";
import { migrateGuildAccountLinks } from "../database/migrations/guild-account-links";
import { migrateGuildTavern } from "../database/migrations/guild-tavern";
import {
  migrateGuildConsolidation,
  guildConsolidationReady,
} from "../database/migrations/guild-consolidation";
const db = new DatabaseSync(":memory:");
try {
  migrateGuildFoundation(db);
  migrateGuildAuth(db);
  migrateGuildUploads(db);
  migrateGuildQuestArt(db);
  migrateGuildAccountLinks(db);
  migrateGuildTavern(db);
  db.exec(`INSERT INTO guild_members(id,display_name,slug,role,status) VALUES('member','Fixture','fixture','guilder','active');
 INSERT INTO guild_sessions(id,member_id,token_hash,created_at,expires_at) VALUES('session','member','session-hash','2026-11-29T00:00:00Z','2026-11-30T00:00:00Z');
 INSERT INTO guild_oauth_flows(id,provider,state_hash,nonce_hash,pkce_challenge,redirect_uri,created_at,expires_at) VALUES('flow','google','state','nonce','challenge','https://fixture.invalid/auth/callback','2026-11-29T00:00:00Z','2026-11-30T00:00:00Z');
 INSERT INTO guild_oauth_links VALUES('flow','member','session');
 INSERT INTO guild_tavern_tickets VALUES('unused','member','session','2026-11-30T00:00:00Z',NULL),('used','member','session','2026-11-30T00:00:00Z','2026-11-29T00:01:00Z');
 INSERT INTO guild_tavern_connections VALUES('connection','member','session','2026-11-30T00:00:00Z');
 INSERT INTO guild_push_subscriptions(id,member_id,endpoint,p256dh,auth) VALUES('imported','member','https://fcm.googleapis.com/fake','public-key','auth-key');
 CREATE TABLE guild_tavern_access(collision TEXT);`);
  assert.throws(() => migrateGuildConsolidation(db), /already exists/);
  assert.equal(guildConsolidationReady(db), false);
  assert.equal(
    db.prepare("SELECT count(*) n FROM guild_oauth_links").get()!.n,
    1,
  );
  assert.equal(
    db
      .prepare("PRAGMA table_info(guild_oauth_flows)")
      .all()
      .some((row) => row.name === "link_member_id"),
    false,
  );
  db.exec("DROP TABLE guild_tavern_access");
  assert.equal(migrateGuildConsolidation(db).applied, true);
  assert.equal(migrateGuildConsolidation(db).applied, false);
  const flow = db.prepare("SELECT * FROM guild_oauth_flows").get()!;
  assert.equal(flow.link_member_id, "member");
  assert.equal(flow.link_session_id, "session");
  assert.equal(flow.state_hash, "state");
  assert.equal(flow.pkce_challenge, "challenge");
  assert.equal(
    db.prepare("SELECT count(*) n FROM guild_tavern_access").get()!.n,
    3,
  );
  assert.equal(
    db
      .prepare(
        "SELECT used_at FROM guild_tavern_access WHERE kind='ticket' AND token_hash='used'",
      )
      .get()!.used_at,
    "2026-11-29T00:01:00Z",
  );
  assert.equal(
    db
      .prepare(
        "SELECT kind FROM guild_tavern_access WHERE token_hash='connection'",
      )
      .get()!.kind,
    "connection",
  );
  for (const table of [
    "guild_oauth_links",
    "guild_tavern_tickets",
    "guild_tavern_connections",
  ])
    assert.equal(
      db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
        .get(table),
      undefined,
    );
  assert.equal(
    db.prepare("SELECT origin FROM guild_push_subscriptions").get()!.origin,
    null,
  );
  assert.equal(
    db.prepare("SELECT registered_at FROM guild_push_subscriptions").get()!
      .registered_at,
    null,
  );
  assert.throws(
    () =>
      db
        .prepare(
          "INSERT INTO guild_tavern_access VALUES('connection','bad','member','session','2026-11-30','2026-11-29')",
        )
        .run(),
    /CHECK/,
  );
  assert.throws(
    () => db.prepare("UPDATE guild_oauth_flows SET link_session_id=NULL").run(),
    /CHECK/,
  );
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  console.log(
    "Guild consolidation verified: rollback/idempotence, pending OIDC links, spent tickets, live connections, foreign keys and dormant imported push registrations preserved.",
  );
} finally {
  db.close();
}
