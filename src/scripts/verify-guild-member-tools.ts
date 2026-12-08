import assert from "node:assert/strict";
import { verifyGuildMemberToolsHttp } from "./verify-guild-member-tools-http";
import { verifyGuildDecemberCharacters } from "./verify-guild-december-characters";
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
import {
  previewGuildMemberMerge,
  mergeGuildMembers,
} from "../guild/member-merge";
import { creditGuildXp, reverseGuildXp } from "../guild/progression";
import { reconcileGuildXpAchievements } from "../guild/xp-achievements";
import {
  issueGuildSession,
  authenticateGuildSession,
  type GuildPrincipal,
} from "../guild/auth";

const db = new DatabaseSync(":memory:");
try {
  for (const migrate of [
    migrateGuildFoundation,
    migrateGuildAuth,
    migrateGuildUploads,
    migrateGuildQuestArt,
    migrateGuildAccountLinks,
    migrateGuildTavern,
    migrateGuildConsolidation,
    migrateGuildLegacyTop5,
  ])
    migrate(db);
  const add = db.prepare(
    "INSERT INTO guild_members(id,display_name,slug,role,status,created_at,character_name,xp,is_host) VALUES(?,?,?,?,'active',?,?,?,?)",
  );
  add.run(
    "admin0000000001",
    "Galdrim",
    "galdrim",
    "admin",
    "2020-01-01",
    "Galdrim",
    0,
    1,
  );
  add.run(
    "cereza000000001",
    "Cereza",
    "cereza",
    "guilder",
    "2021-01-01",
    "Cereza",
    1000,
    0,
  );
  add.run(
    "google000000001",
    "Amanayara Francis",
    "amanayara",
    "pending",
    "2026-12-01",
    null,
    25,
    0,
  );
  add.run(
    "a8r5k9kep27eru9",
    "Eliel",
    "eliel",
    "guilder",
    "2021-01-01",
    null,
    0,
    0,
  );
  add.run(
    "5563a32f1fd5c97",
    "Odac",
    "odac",
    "guilder",
    "2021-01-01",
    null,
    0,
    0,
  );
  db.prepare(
    "UPDATE guild_members SET avatar_url='https://example.test/custom.png',portrait_default='/guild/portraits/old.png' WHERE slug='eliel'",
  ).run();
  assert.equal(migrateGuildMemberTools(db).applied, true);
  assert.equal(migrateGuildMemberTools(db).applied, false);
  assert.equal(
    db
      .prepare("SELECT tavern_character FROM guild_members WHERE slug='eliel'")
      .get()!.tavern_character,
    "papaco",
  );
  assert.equal(
    db.prepare("SELECT avatar_url FROM guild_members WHERE slug='eliel'").get()!
      .avatar_url,
    "https://example.test/custom.png",
  );
  assert.equal(
    db
      .prepare("SELECT tavern_character FROM guild_members WHERE slug='odac'")
      .get()!.tavern_character,
    "odac",
  );

  db.prepare(
    "INSERT INTO guild_achievements(id,name,rarity,active,image_url) VALUES('original1000xp1','1.000 XP','Incomum',1,'https://example.test/original.webp')",
  ).run();
  const principal: GuildPrincipal = {
    id: "admin0000000001",
    role: "admin",
    status: "active",
    sessionId: "synthetic",
  };
  db.prepare(
    "INSERT INTO guild_identities(id,member_id,provider,subject,verified_at) VALUES('googleidentity1','google000000001','google','synthetic-google-subject','2026-12-01')",
  ).run();
  db.prepare(
    "INSERT INTO guild_member_contacts(id,member_id,kind,normalized_value,purpose,verified_at) VALUES('googlecontact01','google000000001','email','synthetic@example.test','login-contact','2026-12-01')",
  ).run();
  db.prepare(
    "INSERT INTO guild_support_periods(id,member_id,start_date) VALUES('period000000001','cereza000000001','2021-01-01')",
  ).run();
  db.prepare(
    "INSERT INTO guild_xp_ledger(id,member_id,event_key,delta_xp,source_domain,source_type) VALUES('oldxp0000000001','cereza000000001','same-event',1000,'legacy','import')",
  ).run();
  db.prepare(
    "INSERT INTO guild_xp_ledger(id,member_id,event_key,delta_xp,source_domain,source_type) VALUES('newxp0000000001','google000000001','new-event',25,'mission','manual')",
  ).run();
  db.prepare(
    "INSERT INTO guild_xp_ledger(id,member_id,event_key,delta_xp,source_domain,source_type) VALUES('duplicatexp001','google000000001','same-event',1000,'legacy','import')",
  ).run();
  db.prepare(
    "INSERT INTO guild_films(id,slug,title,year) VALUES('film00000000001','example-film','Example',2026)",
  ).run();
  db.prepare(
    "INSERT INTO guild_film_reviews(id,film_id,member_id,rating) VALUES('reviewold000001','film00000000001','cereza000000001',8)",
  ).run();
  db.prepare(
    "INSERT INTO guild_film_reviews(id,film_id,member_id,rating) VALUES('reviewnew000001','film00000000001','google000000001',10)",
  ).run();
  const duplicateSession = issueGuildSession(db, "google000000001", {
    allowedOrigins: ["https://guild.example"],
    sessionSeconds: 3600,
    telegram: { clientId: "", clientSecret: "" },
    google: { clientId: "", clientSecret: "" },
  });
  const pair = { source_id: "google000000001", target_id: "cereza000000001" };
  const sessionId = String(
    db
      .prepare("SELECT id FROM guild_sessions WHERE member_id=?")
      .get(pair.source_id)!.id,
  );
  db.prepare(
    "INSERT INTO guild_tavern_access(kind,token_hash,member_id,session_id,expires_at) VALUES('ticket','legacy-ticket',?,?,?)",
  ).run(pair.source_id, sessionId, "2099-01-01");
  db.prepare(
    "INSERT INTO guild_tavern_access(kind,token_hash,member_id,session_id,expires_at) VALUES('connection','legacy-connection',?,?,?)",
  ).run(pair.source_id, sessionId, "2099-01-01");
  assert.throws(() =>
    previewGuildMemberMerge(db, { ...principal, role: "guilder" }, pair),
  );
  assert.throws(() =>
    previewGuildMemberMerge(db, principal, {
      source_id: pair.target_id,
      target_id: pair.source_id,
    }),
  );
  const stale = previewGuildMemberMerge(db, principal, pair);
  db.prepare("UPDATE guild_members SET bio='new value' WHERE id=?").run(
    pair.source_id,
  );
  assert.throws(
    () =>
      mergeGuildMembers(db, principal, { ...pair, revision: stale.revision }),
    /merge_preview_changed/,
  );
  const preview = previewGuildMemberMerge(db, principal, pair);
  const merged = mergeGuildMembers(db, principal, {
    ...pair,
    revision: preview.revision,
  });
  assert.equal(merged.target_id, pair.target_id);
  assert.equal(
    mergeGuildMembers(db, principal, { ...pair, revision: preview.revision })
      .already,
    true,
  );
  assert.equal(
    db
      .prepare("SELECT character_name FROM guild_members WHERE id=?")
      .get(pair.target_id)!.character_name,
    "Cereza",
  );
  assert.equal(
    db
      .prepare(
        "SELECT member_id FROM guild_identities WHERE id='googleidentity1'",
      )
      .get()!.member_id,
    pair.target_id,
  );
  assert.equal(
    db
      .prepare(
        "SELECT member_id FROM guild_support_periods WHERE id='period000000001'",
      )
      .get()!.member_id,
    pair.target_id,
  );
  assert.equal(
    db
      .prepare("SELECT status FROM guild_members WHERE id=?")
      .get(pair.source_id)!.status,
    "blocked",
  );
  assert.throws(() =>
    authenticateGuildSession(db, "Bearer " + duplicateSession.token),
  );
  assert.ok(
    String(
      db
        .prepare(
          "SELECT expires_at FROM guild_tavern_access WHERE token_hash='legacy-ticket'",
        )
        .get()!.expires_at,
    ) < "2099",
  );
  assert.ok(
    String(
      db
        .prepare(
          "SELECT expires_at FROM guild_tavern_access WHERE token_hash='legacy-connection'",
        )
        .get()!.expires_at,
    ) < "2099",
  );
  assert.equal(
    db.prepare("SELECT xp FROM guild_members WHERE id=?").get(pair.target_id)!
      .xp,
    1025,
  );
  assert.equal(
    db
      .prepare("SELECT rating FROM guild_film_reviews WHERE member_id=?")
      .get(pair.target_id)!.rating,
    8,
  );
  assert.equal(
    db
      .prepare("SELECT rating FROM guild_film_reviews WHERE member_id=?")
      .get(pair.source_id)!.rating,
    10,
  );
  assert.equal(
    db
      .prepare(
        "SELECT count(*) n FROM guild_xp_ledger WHERE member_id=? AND event_key='same-event'",
      )
      .get(pair.target_id)!.n,
    1,
  );

  const state = reconcileGuildXpAchievements(
    db,
    new Date("2026-12-04T12:00:00Z"),
  );
  assert.equal(state.annual, 0);
  assert.equal(
    db
      .prepare(
        "SELECT achievement_id FROM guild_xp_achievement_rules WHERE minimum_xp=1000",
      )
      .get()!.achievement_id,
    "original1000xp1",
  );
  assert.equal(
    db
      .prepare(
        "SELECT image_url FROM guild_achievements WHERE id='original1000xp1'",
      )
      .get()!.image_url,
    "https://example.test/original.webp",
  );
  const xpInput = {
    memberId: pair.target_id,
    eventKey: "reaching-10000",
    xp: 9000,
    score: 1,
    total: 1,
    domain: "mission" as const,
    type: "manual",
    sourceId: "synthetic",
  };
  db.exec("BEGIN IMMEDIATE");
  creditGuildXp(db, xpInput);
  creditGuildXp(db, xpInput);
  db.exec("COMMIT");
  assert.equal(
    db
      .prepare(
        "SELECT count(*) n FROM guild_member_achievements WHERE member_id=? AND achievement_id='guildxp10000'",
      )
      .get(pair.target_id)!.n,
    1,
  );
  assert.equal(
    db.prepare("SELECT xp FROM guild_members WHERE id=?").get(pair.target_id)!
      .xp,
    10025,
  );
  db.exec("BEGIN IMMEDIATE");
  const high = creditGuildXp(db, {
    ...xpInput,
    eventKey: "reaching-50000",
    xp: 40000,
  });
  db.exec("COMMIT");
  assert.equal(
    db
      .prepare(
        "SELECT count(*) n FROM guild_member_achievements WHERE achievement_id='guildxp50000'",
      )
      .get()!.n,
    1,
  );
  db.exec("BEGIN IMMEDIATE");
  reverseGuildXp(db, String(high.grant.id), principal.id, "synthetic reversal");
  db.exec("COMMIT");
  db.prepare(
    "UPDATE guild_xp_ledger SET created_at='2026-12-31T23:00:00Z'",
  ).run();
  assert.equal(
    reconcileGuildXpAchievements(db, new Date("2027-01-01T02:59:59Z")).annual,
    0,
  );
  assert.equal(
    reconcileGuildXpAchievements(db, new Date("2027-01-01T03:00:00Z")).annual,
    1,
  );
  assert.equal(
    reconcileGuildXpAchievements(db, new Date("2027-02-01T03:00:00Z")).annual,
    0,
  );
  assert.equal(
    db.prepare("SELECT score FROM guild_xp_year_awards WHERE year=2026").get()!
      .score,
    10025,
  );
  assert.equal(
    db
      .prepare(
        "SELECT member_id FROM guild_member_achievements WHERE achievement_id='guildxpyear2026'",
      )
      .get()!.member_id,
    pair.target_id,
  );
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  console.log(
    "Guild member tools: identity transfer, oldest profile, revoked session, retries, XP thresholds, original badge and Brasília annual award passed.",
  );
} finally {
  db.close();
}

verifyGuildDecemberCharacters();
verifyGuildMemberToolsHttp().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
