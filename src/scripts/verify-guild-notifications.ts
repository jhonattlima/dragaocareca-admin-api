import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { migrateGuildFoundation } from "../database/migrations/guild-foundation";
import { migrateGuildAuth } from "../database/migrations/guild-auth";
import { migrateGuildUploads } from "../database/migrations/guild-uploads";
import { migrateGuildQuestArt } from "../database/migrations/guild-quest-art";
import { migrateGuildAccountLinks } from "../database/migrations/guild-account-links";
import { migrateGuildTavern } from "../database/migrations/guild-tavern";
import { migrateGuildConsolidation } from "../database/migrations/guild-consolidation";
import { acknowledgeGuildPushDelivery, claimGuildPushDeliveries, generateGuildScheduledNotifications, getGuildNotifications, updateGuildNotifications } from "../guild/notifications";
import { cleanupGuildUploads, storeGuildUpload } from "../guild/uploads";
import type { GuildPrincipal } from "../guild/auth";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "guild-notification-"));
const database = path.join(root, "test.sqlite");
const storage = path.join(root, "files");
const db = new DatabaseSync(database);
try {
  migrateGuildFoundation(db); migrateGuildAuth(db); migrateGuildUploads(db); migrateGuildQuestArt(db); migrateGuildAccountLinks(db); migrateGuildTavern(db); migrateGuildConsolidation(db);
  db.prepare("INSERT INTO guild_members(id,display_name,slug,role,status,birthday_md) VALUES('member','Membro','membro','guilder','active','01-02')").run();
  const principal: GuildPrincipal = { id: "member", role: "guilder", status: "active", sessionId: "session" };
  process.env.GUILD_ALLOWED_ORIGINS = "https://guilda-v2.76.13.229.58.nip.io";
  updateGuildNotifications(db, principal, { enabled: true });
  updateGuildNotifications(db, principal, {
    origin: "https://guilda-v2.76.13.229.58.nip.io",
    subscription: { endpoint: "https://fcm.googleapis.com/fcm/send/device", expirationTime: null, keys: { p256dh: "a".repeat(80), auth: "b".repeat(20) } },
  });
  const browserSubscription = {
    endpoint: "https://fcm.googleapis.com/fcm/send/device",
    keys: { p256dh: "a".repeat(80), auth: "b".repeat(20) },
  };
  for (const expirationTime of [undefined, null, 0, 1_800_000_000_000, 1_800_000_000_000.5]) {
    updateGuildNotifications(db, principal, {
      origin: "https://guilda-v2.76.13.229.58.nip.io",
      subscription: { ...browserSubscription, expirationTime },
    });
  }
  for (const subscription of [
    ...[-1, "1800000000000", true, {}, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1].map((expirationTime) => ({ ...browserSubscription, expirationTime })),
    { ...browserSubscription, unknown: true },
    { ...browserSubscription, keys: { ...browserSubscription.keys, unknown: true } },
    { ...browserSubscription, keys: { ...browserSubscription.keys, auth: "malformed" } },
    ...[
      "http://fcm.googleapis.com/fcm/send/device", "https://localhost/push",
      "https://fcm.googleapis.com.evil.invalid/push", "https://user:password@fcm.googleapis.com/push",
      "https://fcm.googleapis.com:8443/push", "https://fcm.googleapis.com/push#fragment",
    ].map((endpoint) => ({ ...browserSubscription, endpoint, expirationTime: null })),
  ]) {
    assert.throws(() => updateGuildNotifications(db, principal, {
      enabled: false,
      origin: "https://guilda-v2.76.13.229.58.nip.io",
      subscription,
    }), "malformed browser DTOs and unsafe endpoints remain rejected");
    assert.equal(getGuildNotifications(db, principal).enabled, true, "rejected update must not disable reminders");
  }
  db.prepare("INSERT INTO guild_push_subscriptions(id,member_id,endpoint,p256dh,auth,origin,registered_at) VALUES('legacy','member','https://fcm.googleapis.com/fcm/send/legacy',?,?,NULL,NULL)").run("c".repeat(80), "d".repeat(20));
  const now = Date.parse("2026-01-02T13:05:00.000Z");
  db.prepare("UPDATE guild_push_subscriptions SET registered_at=? WHERE id<>'legacy'").run("2026-01-02T12:00:00.000Z");
  assert.equal(generateGuildScheduledNotifications(db, now), 2);
  const inbox = getGuildNotifications(db, principal);
  assert.equal(inbox.notifications.length, 2);
  const jobs = claimGuildPushDeliveries(db, 50, now);
  assert.equal(jobs.length, 1, "only notifications scheduled after device registration may target the preview-origin subscription");
  for (const job of jobs as any[]) {
    assert.deepEqual(Object.keys(job.subscription).sort(), ["endpoint", "keys"], "sender receives the canonical subscription, without browser metadata");
    assert.equal(job.subscription.endpoint.includes("legacy"), false);
    acknowledgeGuildPushDelivery(db, { id: job.id, lease: job.lease, sent: true, expired: false }, now);
  }
  assert.equal(Number(db.prepare("SELECT count(*) AS n FROM guild_push_deliveries WHERE status='sent'").get()!.n), 1);
  assert.equal(claimGuildPushDeliveries(db, 50, now).length, 0);

  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  const orphan = storeGuildUpload(db, storage, principal, "avatar", png, "avatar.png", "image/png");
  db.prepare("UPDATE guild_files SET created_at='2020-01-01T00:00:00.000Z' WHERE id=?").run(orphan.id);
  assert.equal(cleanupGuildUploads(db, storage, Date.now(), principal.id), 1);
  assert.equal(db.prepare("SELECT 1 FROM guild_files WHERE id=?").get(orphan.id), undefined);
  const attached = storeGuildUpload(db, storage, principal, "avatar", png, "avatar.png", "image/png");
  db.prepare("UPDATE guild_members SET avatar_file_id=? WHERE id='member'").run(attached.id);
  db.prepare("UPDATE guild_files SET created_at='2020-01-01T00:00:00.000Z' WHERE id=?").run(attached.id);
  assert.equal(cleanupGuildUploads(db, storage, Date.now(), principal.id), 0);
  assert.ok(db.prepare("SELECT 1 FROM guild_files WHERE id=?").get(attached.id));
  console.log("Guild notifications: browser subscription DTO, strict validation, endpoint safety, dormant subscriptions, leases and upload retention verified");
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
