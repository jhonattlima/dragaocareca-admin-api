import assert from "node:assert/strict";
import type { Server } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { migrateGuildFoundation } from "../database/migrations/guild-foundation";
import { migrateGuildAuth } from "../database/migrations/guild-auth";
import { migrateGuildUploads } from "../database/migrations/guild-uploads";
import { migrateGuildQuestArt } from "../database/migrations/guild-quest-art";
import { migrateGuildAccountLinks } from "../database/migrations/guild-account-links";
import { migrateGuildTavern } from "../database/migrations/guild-tavern";
import { migrateGuildConsolidation } from "../database/migrations/guild-consolidation";
import { migrateGuildLegacyTop5 } from "../database/migrations/guild-legacy-top5";
import { migrateGuildMemberTools, guildMemberToolsReady } from "../database/migrations/guild-member-tools";
import { issueGuildSession, GuildAuthError, type GuildAuthSettings } from "../guild/auth";

/** Entirely synthetic in-memory database. No app bootstrap, worker or provider. */
export async function verifyGuildMemberToolsHttp() {
  const [{ default: express }, { ZodError }, { createGuildCommunityRouter }, { createGuildNotificationRouter }] = await Promise.all([
    import("express"), import("zod"),
    import("../routes/guild-community.routes.js"),
    import("../routes/guild-notification.routes.js"),
  ]);
  const db = new DatabaseSync(":memory:");
  let server: Server | undefined;
  try {
    for (const migrate of [migrateGuildFoundation, migrateGuildAuth, migrateGuildUploads,
      migrateGuildQuestArt, migrateGuildAccountLinks, migrateGuildTavern,
      migrateGuildConsolidation, migrateGuildLegacyTop5]) migrate(db);
    const ids = { admin: "a".repeat(15), older: "b".repeat(15), newer: "c".repeat(15), viewer: "d".repeat(15) };
    const add = db.prepare("INSERT INTO guild_members(id,display_name,slug,role,status,created_at,character_name,bio) VALUES(?,?,?,?,'active',?,?,?)");
    add.run(ids.admin, "Synthetic administrator", "http-admin", "admin", "2020-01-01", "Admin fixture", "");
    add.run(ids.older, "Synthetic original", "http-older", "guilder", "2021-01-01", "Original fixture", "Preserve original biography");
    add.run(ids.newer, "Synthetic duplicate", "http-newer", "guilder", "2026-12-01", "Duplicate fixture", "");
    add.run(ids.viewer, "Synthetic member", "http-viewer", "guilder", "2022-01-01", null, "");
    const origin = process.env.GUILD_ALLOWED_ORIGINS?.split(",")[0] ?? "https://guilda-v2.76.13.229.58.nip.io";
    const settings: GuildAuthSettings = {
      allowedOrigins: [origin], sessionSeconds: 3600,
      telegram: { clientId: "", clientSecret: "" }, google: { clientId: "", clientSecret: "" },
    };
    const tokens = {
      admin: issueGuildSession(db, ids.admin, settings).token,
      viewer: issueGuildSession(db, ids.viewer, settings).token,
      newer: issueGuildSession(db, ids.newer, settings).token,
    };
    const pair = { source_id: ids.newer, target_id: ids.older };
    const app = express();
    app.use(express.json());
    app.use("/v1/guild", createGuildCommunityRouter(() => db));
    app.use("/v1/guild", createGuildNotificationRouter(() => db));
    app.use((error: unknown, _req: import("express").Request, res: import("express").Response, _next: import("express").NextFunction) => {
      if (error instanceof GuildAuthError) { res.status(error.status).json({ code: error.code }); return; }
      if (error instanceof ZodError) { res.status(400).json({ code: "validation_error" }); return; }
      res.status(500).json({ code: "unexpected_fixture_error" });
    });
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}/v1/guild`;
    const request = async (route: string, body: unknown, token?: string) => {
      const response = await fetch(base + route, {
        method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
        body: JSON.stringify(body),
      });
      return { response, body: await response.json() as Record<string, any> };
    };
    const previewRoute = "/admin/member-merges/preview", mergeRoute = "/admin/member-merges";
    for (const token of [undefined, "invalid", "synthetic.podcast.jwt"]) {
      assert.equal((await request(previewRoute, pair, token)).response.status, 401);
    }
    assert.equal((await request(previewRoute, pair, tokens.viewer)).response.status, 403);
    assert.equal(guildMemberToolsReady(db), false);
    const schemaBefore = db.prepare("SELECT name,sql FROM sqlite_master ORDER BY name").all();
    for (const route of [previewRoute, mergeRoute]) {
      const missing = await request(route, pair, tokens.admin);
      assert.equal(missing.response.status, 503);
      assert.equal(missing.body.code, "member_tools_not_provisioned");
      assert.match(missing.response.headers.get("cache-control") ?? "", /no-store/);
    }
    assert.deepEqual(db.prepare("SELECT name,sql FROM sqlite_master ORDER BY name").all(), schemaBefore,
      "requests must never silently create the missing migration");
    assert.equal(migrateGuildMemberTools(db).applied, true, "explicit migration in this synthetic fixture only");
    assert.equal(migrateGuildMemberTools(db).applied, false);
    assert.equal(guildMemberToolsReady(db), true);
    const reversed = await request(previewRoute, { source_id: ids.older, target_id: ids.newer }, tokens.admin);
    assert.equal(reversed.response.status, 409);
    assert.equal(reversed.body.code, "keep_oldest_member");
    const first = await request(previewRoute, pair, tokens.admin);
    assert.equal(first.response.status, 200);
    assert.equal(first.body.target.id, ids.older);
    assert.match(first.body.revision, /^[a-f0-9]{64}$/);
    assert.match(first.response.headers.get("cache-control") ?? "", /no-store/);
    assert.equal((await request(mergeRoute, pair, tokens.admin)).body.code, "merge_preview_changed");
    db.prepare("UPDATE guild_members SET bio='Changed synthetic state' WHERE id=?").run(ids.newer);
    const stale = await request(mergeRoute, { ...pair, revision: first.body.revision }, tokens.admin);
    assert.equal(stale.response.status, 409);
    assert.equal(stale.body.code, "merge_preview_changed");
    const fresh = await request(previewRoute, pair, tokens.admin);
    assert.notEqual(fresh.body.revision, first.body.revision);
    const merged = await request(mergeRoute, { ...pair, revision: fresh.body.revision }, tokens.admin);
    assert.equal(merged.response.status, 200);
    assert.equal(merged.body.target_id, ids.older);
    assert.equal((await request(mergeRoute, { ...pair, revision: fresh.body.revision }, tokens.admin)).body.already, true);
    const original = db.prepare("SELECT character_name,bio FROM guild_members WHERE id=?").get(ids.older)!;
    assert.equal(original.character_name, "Original fixture");
    assert.equal(original.bio, "Preserve original biography");
    assert.equal(Number(db.prepare("SELECT count(*) n FROM guild_member_merges").get()!.n), 1);
    assert.equal((await request(previewRoute, pair, tokens.newer)).response.status, 401, "retired account session is revoked");
    const endpoint = "https://fcm.googleapis.com/fcm/send/synthetic-http-device";
    const subscription = { endpoint, expirationTime: null, keys: { p256dh: "a".repeat(80), auth: "b".repeat(20) } };
    assert.equal((await request("/notifications/preferences", { origin, subscription })).response.status, 401);
    const registration = await request("/notifications/preferences", { origin, subscription }, tokens.viewer);
    assert.equal(registration.response.status, 200, "normal browser DTO reaches the real notification route");
    assert.equal(registration.body.ok, true);
    assert.equal(Number(db.prepare("SELECT count(*) n FROM guild_push_subscriptions WHERE endpoint=?").get(endpoint)!.n), 1);
    for (const invalid of [
      { ...subscription, expirationTime: "invalid" }, { ...subscription, extra: true },
      { ...subscription, endpoint: "https://localhost/push" },
    ]) {
      assert.equal((await request("/notifications/preferences", { origin, subscription: invalid }, tokens.viewer)).response.status, 400);
    }
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    console.log("Guild member tools HTTP: opaque sessions, missing-009 guard/no DDL, explicit fixture migration, oldest account, stale preview, confirmation and browser push DTO passed.");
  } finally {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server!.close((error) => error ? reject(error) : resolve());
        server!.closeAllConnections();
      });
    }
    db.close();
  }
}

if (require.main === module) {
  verifyGuildMemberToolsHttp().catch((error) => { console.error(error); process.exitCode = 1; });
}
