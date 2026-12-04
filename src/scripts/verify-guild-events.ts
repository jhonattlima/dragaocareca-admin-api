import { submitStaticQuest } from "../guild/static-quests";
import { guildRankings } from "../guild/rankings";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrateGuildFoundation } from "../database/migrations/guild-foundation";
import {
  eventAdministration,
  eventParticipation,
  ownScrollArchive,
  eventCatalog,
  eventState,
  saveEvent,
  saveScrollDefinition,
  discoverScrolls,
  publicEvents,
  saveFoundScroll,
} from "../guild/events";
import type { GuildPrincipal } from "../guild/auth";
const db = new DatabaseSync(":memory:");
migrateGuildFoundation(db);
const principal: GuildPrincipal = {
    id: "one",
    role: "guilder",
    status: "active",
    sessionId: "fixture",
  },
  admin = { ...principal, id: "admin", role: "admin" };
for (const id of ["one", "two", "admin"])
  db.prepare(
    "INSERT INTO guild_members(id,display_name,slug,status,role) VALUES(?,?,?,'active',?)",
  ).run(id, id, id, id === "admin" ? "admin" : "guilder");
const now = Date.parse("2026-11-25T12:00:00Z");
try {
  assert.throws(
    () => saveScrollDefinition(db, principal, {}),
    /guild_admin_required/,
  );
  const scroll = saveScrollDefinition(db, admin, {
    title: "Original title",
    body: "Original body",
    author: "Writer",
    wiki_place: eventCatalog.places[0]!.id,
    archived: false,
  });
  const object = eventCatalog.objects[0]!.id;
  const input = {
    title: "Hunt",
    starts_at: new Date(now - 1000).toISOString(),
    ends_at: new Date(now + 60000).toISOString(),
    published: true,
    xp: 10,
    first_bonus: 5,
    items: [{ scroll: String(scroll.id), object_id: object }],
  };
  const event = saveEvent(db, admin, input, undefined, now);
  assert.equal(eventState(event, now), "active");
  assert.equal(publicEvents(db, principal, now)[0]!.found, 0);
  assert.deepEqual(discoverScrolls(db, "one", "not-a-scenery-object", now), []);
  const [first] = discoverScrolls(db, "one", object, now);
  assert.equal(first!.first, true);
  assert.equal(first!.xp, 15);
  assert.deepEqual(discoverScrolls(db, "one", object, now), [first]);
  assert.equal(
    db.prepare("SELECT xp FROM guild_members WHERE id='one'").get()!.xp,
    15,
  );
  saveScrollDefinition(
    db,
    admin,
    {
      title: "Changed bank",
      body: "Changed content",
      author: "Other",
      wiki_place: eventCatalog.places[0]!.id,
      archived: false,
    },
    String(scroll.id),
  );
  const [second] = discoverScrolls(db, "two", object, now);
  assert.equal(second!.first, false);
  assert.equal(second!.xp, 10);
  assert.equal((second!.snapshot as { title: string }).title, "Original title");
  assert.equal(publicEvents(db, principal, now)[0]!.found, 1);
  assert.throws(
    () =>
      saveEvent(
        db,
        admin,
        { ...input, starts_at: new Date(now - 2000).toISOString() },
        String(event.id),
        now,
      ),
    /event_start_locked/,
  );
  assert.throws(
    () => saveFoundScroll(db, { ...principal, id: "two" }, String(first!.id)),
    /discovery_not_found/,
  );
  saveFoundScroll(db, principal, String(first!.id));
  assert.equal(
    db
      .prepare("SELECT count(*) n FROM guild_scroll_discoveries WHERE first=1")
      .get()!.n,
    1,
  );
  assert.equal(eventAdministration(db, admin).scrolls.length, 1);
  assert.equal(
    eventParticipation(db, admin).find((r) => r.id === "one")!.scrolls,
    1,
  );
  assert.equal(ownScrollArchive(db, principal).length, 1);
  assert.equal(
    db.prepare("SELECT sum(delta_xp) n FROM guild_xp_ledger").get()!.n,
    25,
  );
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  const fresh = saveScrollDefinition(db, admin, {
    title: "Another",
    body: "Unpublished",
    author: "Writer",
    wiki_place: eventCatalog.places[0]!.id,
    archived: false,
  });
  saveEvent(
    db,
    admin,
    {
      ...input,
      items: [
        { scroll: String(fresh.id), object_id: eventCatalog.objects[1]!.id },
      ],
    },
    undefined,
    now,
  );
  db.exec(
    "CREATE TRIGGER fail_event_credit BEFORE INSERT ON guild_xp_ledger BEGIN SELECT RAISE(ABORT,'fixture rollback'); END",
  );
  assert.throws(
    () => discoverScrolls(db, "one", eventCatalog.objects[1]!.id, now),
    /fixture rollback/,
  );
  assert.equal(
    db
      .prepare("SELECT first_profile FROM guild_event_scrolls WHERE scroll=?")
      .get(fresh.id)!.first_profile,
    null,
  );
  assert.equal(
    db.prepare("SELECT xp FROM guild_members WHERE id='one'").get()!.xp,
    15,
  );
  assert.equal(
    guildRankings(
      db,
      principal,
      { key: "xp", mode: "all" },
      Date.now() + 86400000,
    ).scores.one,
    15,
  );
  assert.equal(
    guildRankings(db, principal, { key: "apoio" }, now).scores.one,
    0,
  );
  assert.throws(
    () =>
      guildRankings(
        db,
        principal,
        { key: "xp", mode: "custom", start: "2026-11-26", end: "2026-11-25" },
        now,
      ),
    /invalid_ranking_period/,
  );
  assert.throws(
    () => submitStaticQuest(db, principal, "ficha", { answers: [] }),
    /quest_unavailable/,
  );
  assert.throws(
    () =>
      submitStaticQuest(db, principal, "quem-e-quem", { answers: [1, 2, 3] }),
    /quest_unavailable/,
  );
  assert.throws(
    () => submitStaticQuest(db, principal, "palavra", { answers: [] }),
    /quest_requires_domain_action/,
  );
  console.log(
    "Guild events verified: active-time eligibility, admin guards, first discovery, frozen snapshots, retries, ownership, locked starts and atomic XP rollback.",
  );
} finally {
  db.close();
}
