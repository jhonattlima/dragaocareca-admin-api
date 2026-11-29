import { migrateGuildConsolidation } from "../database/migrations/guild-consolidation";
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { migrateGuildFoundation } from "../database/migrations/guild-foundation";
import { migrateGuildAuth } from "../database/migrations/guild-auth";
import { migrateGuildUploads } from "../database/migrations/guild-uploads";
import { migrateGuildQuestArt } from "../database/migrations/guild-quest-art";
import { migrateGuildAccountLinks } from "../database/migrations/guild-account-links";
import { migrateGuildTavern } from "../database/migrations/guild-tavern";
import {
  issueGuildSession,
  authenticateGuildSession,
  type GuildAuthSettings,
} from "../guild/auth";
import {
  issueTavernTicket,
  cuddleGuildBebeholder,
  redeemTavernTicket,
  verifyTavernIngress,
  tavernDiscovery,
} from "../guild/tavern";
const directory = mkdtempSync(path.join(tmpdir(), "dc-tavern-auth-")),
  filename = path.join(directory, "fixture.sqlite");
let db = new DatabaseSync(filename);
const settings: GuildAuthSettings = {
  allowedOrigins: [],
  sessionSeconds: 3600,
  google: { clientId: "", clientSecret: "" },
  telegram: { clientId: "", clientSecret: "" },
};
const secret = "synthetic-tavern-secret-for-tests-only",
  now = Date.now();
async function main() {
  try {
    migrateGuildFoundation(db);
    migrateGuildAuth(db);
    migrateGuildUploads(db);
    migrateGuildQuestArt(db);
    migrateGuildAccountLinks(db);
    assert.equal(migrateGuildTavern(db).applied, true);
    assert.equal(migrateGuildTavern(db).applied, false);
    migrateGuildConsolidation(db);
    db.exec(
      "INSERT INTO guild_members(id,display_name,slug,role,status,tavern_character,tavern_master) VALUES('member','Fixture','fixture','guilder','active','galdrim',0)",
    );
    const session = issueGuildSession(db, "member", settings),
      p = authenticateGuildSession(db, "Bearer " + session.token),
      ticket = issueTavernTicket(db, p, now);
    assert.equal(cuddleGuildBebeholder(db, p, now).xp, 1);
    assert.equal(cuddleGuildBebeholder(db, p, now).xp, 0);
    assert.equal(
      db.prepare("SELECT xp FROM guild_members WHERE id='member'").get()!.xp,
      1,
    );
    assert.notEqual(
      db.prepare("SELECT token_hash FROM guild_tavern_access").get()!
        .token_hash,
      ticket.ticket,
    );
    const body = { ticket: ticket.ticket },
      timestamp = String(now),
      nonce = randomBytes(18).toString("base64url"),
      digest = createHash("sha256").update(JSON.stringify(body)).digest("hex"),
      signature = createHmac("sha256", secret)
        .update([timestamp, nonce, "POST", "/redeem", digest].join("\n"))
        .digest("hex"),
      headers = { timestamp, nonce, signature };
    assert.throws(
      () =>
        verifyTavernIngress(
          db,
          secret,
          "POST",
          "/discover",
          body,
          headers,
          now,
        ),
      /invalid_tavern_signature/,
    );
    assert.throws(
      () =>
        verifyTavernIngress(
          db,
          secret,
          "POST",
          "/redeem",
          { ticket: "changed" },
          headers,
          now,
        ),
      /invalid_tavern_signature/,
    );
    verifyTavernIngress(db, secret, "POST", "/redeem", body, headers, now);
    db.close();
    db = new DatabaseSync(filename);
    assert.throws(
      () =>
        verifyTavernIngress(db, secret, "POST", "/redeem", body, headers, now),
      /tavern_request_replayed/,
    );
    const result = redeemTavernTicket(db, body, now);
    assert.equal(result.traveler.id, "member");
    assert.equal(result.traveler.characterId, "galdrim");
    assert.equal(result.traveler.canPreview, false);
    db.close();
    db = new DatabaseSync(filename);
    assert.throws(
      () => redeemTavernTicket(db, body, now),
      /invalid_tavern_ticket/,
    );
    assert.deepEqual(
      tavernDiscovery(
        db,
        { connection: result.connection, object: "nonexistent" },
        now,
      ),
      { finds: [] },
    );
    assert.throws(
      () =>
        tavernDiscovery(
          db,
          { connection: ticket.ticket, object: "anything" },
          now,
        ),
      /invalid_tavern_connection/,
    );
    assert.throws(
      () => redeemTavernTicket(db, { ticket: result.connection }, now),
      /invalid_tavern_ticket/,
    );
    for (let n = 0; n < 11; n++) {
      const additional = issueTavernTicket(db, p, now);
      redeemTavernTicket(db, { ticket: additional.ticket }, now);
    }
    const expired = issueTavernTicket(db, p, now);
    assert.throws(
      () => redeemTavernTicket(db, { ticket: expired.ticket }, now + 60001),
      /invalid_tavern_ticket/,
    );
    db.prepare("UPDATE guild_sessions SET revoked_at=? WHERE id=?").run(
      new Date(now).toISOString(),
      p.sessionId,
    );
    assert.throws(
      () =>
        tavernDiscovery(
          db,
          { connection: result.connection, object: "anything" },
          now,
        ),
      /member_session_expired/,
    );
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    const express = (await import("express")).default;
    for (const key of [
      "FEED_BASE_LINK",
      "FEED_AUDIO_BASE",
      "FEED_IMAGE_BASE",
      "FEED_SITE",
    ])
      process.env[key] = "https://fixture.invalid";
    process.env.FEED_TITLE = "Fixture";
    process.env.FEED_DESCRIPTION = "Fixture";
    const {
      createGuildTavernRouter,
    } = require("../routes/guild-tavern.routes");
    const app = express();
    app.use(express.json({ limit: "8kb" }));
    app.use(
      "/v1/guild",
      createGuildTavernRouter(() => db, secret),
    );
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw Error("No address");
      const base = "http://127.0.0.1:" + address.port + "/v1/guild";
      const newSession = issueGuildSession(db, "member", settings),
        bearer = "Bearer " + newSession.token;
      const issued = await fetch(base + "/tavern/tickets", {
        method: "POST",
        headers: { Authorization: bearer, "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(issued.status, 200);
      const proof = (await issued.json()) as { ticket: string };
      const raw = JSON.stringify({ ticket: proof.ticket }),
        at = String(Date.now()),
        random = randomBytes(18).toString("base64url"),
        hash = createHash("sha256").update(raw).digest("hex"),
        mac = createHmac("sha256", secret)
          .update([at, random, "POST", "/redeem", hash].join("\n"))
          .digest("hex");
      const response = await fetch(base + "/internal/tavern/redeem", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Guild-Timestamp": at,
          "X-Guild-Nonce": random,
          "X-Guild-Signature": mac,
        },
        body: raw,
      });
      assert.equal(response.status, 200);
      assert.equal(
        ((await response.json()) as { traveler: { id: string } }).traveler.id,
        "member",
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    console.log(
      "Taverna auth verified: durable single-use tickets and nonce replay checks across reopen, HMAC body/path binding, expiry, canonical identity and revoked-session denial.",
    );
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
