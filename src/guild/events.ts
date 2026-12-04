import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { z } from "zod";
import { GuildAuthError, type GuildPrincipal } from "./auth";
import { guildId, mutateGuild } from "./transactions";
import { creditGuildXp, reconcileGuildJourney } from "./progression";
import { auditGuild } from "./community";
import { birthdayClock } from "./birthdays";
import catalog = require("./event-catalog.cjs");
type Row = Record<string, SQLInputValue>;
export const eventCatalog = catalog as {
  places: { id: string; name: string; href: string }[];
  objects: { id: string; name: string }[];
};
const member = (p: GuildPrincipal) => {
  if (p.status !== "active" || p.role === "pending")
    throw new GuildAuthError("membership_pending", 403);
};
const admin = (p: GuildPrincipal) => {
  member(p);
  if (p.role !== "admin") throw new GuildAuthError("guild_admin_required", 403);
};
const id = z.string().min(1).max(128),
  amount = z.number().int().min(0).max(10000);
export const scrollInput = z
  .object({
    title: z.string().trim().min(1).max(160),
    body: z.string().trim().min(1).max(30000),
    author: z.string().trim().min(1).max(120),
    wiki_place: z
      .string()
      .refine((v) => eventCatalog.places.some((p) => p.id === v)),
    archived: z.boolean(),
  })
  .strict();
export const eventInput = z
  .object({
    title: z.string().trim().min(1).max(160),
    starts_at: z.iso.datetime({ offset: true }),
    ends_at: z.iso.datetime({ offset: true }),
    published: z.boolean(),
    xp: amount,
    first_bonus: amount,
    items: z
      .array(
        z
          .object({
            scroll: id,
            object_id: z
              .string()
              .refine((v) => eventCatalog.objects.some((o) => o.id === v)),
          })
          .strict(),
      )
      .min(1)
      .max(50),
  })
  .strict()
  .refine(
    (v) => Date.parse(v.ends_at) > Date.parse(v.starts_at),
    "invalid_period",
  )
  .refine(
    (v) =>
      new Set(v.items.map((i) => i.scroll)).size === v.items.length &&
      new Set(v.items.map((i) => i.object_id)).size === v.items.length,
    "duplicate_items",
  );
export function eventState(row: Record<string, unknown>, now = Date.now()) {
  const start = Date.parse(String(row.starts_at));
  return !row.published
    ? "draft"
    : now < start - 86400000
      ? "hidden"
      : now < start
        ? "countdown"
        : now < Date.parse(String(row.ends_at))
          ? "active"
          : "ended";
}
export function publicEvents(
  db: DatabaseSync,
  p: GuildPrincipal,
  now = Date.now(),
) {
  member(p);
  return db
    .prepare("SELECT * FROM guild_events ORDER BY starts_at,id")
    .all()
    .flatMap((row) => {
      const state = eventState(row, now);
      if (!["active", "countdown"].includes(state)) return [];
      const count = db
        .prepare(
          "SELECT count(*) AS total,count(d.id) AS found FROM guild_event_scrolls i LEFT JOIN guild_scroll_discoveries d ON d.item=i.id AND d.member_id=? WHERE i.event=?",
        )
        .get(p.id, String(row.id))!;
      return [
        {
          id: row.id,
          title: row.title,
          start: Date.parse(String(row.starts_at)),
          end: Date.parse(String(row.ends_at)),
          state,
          total: Number(count.total),
          found: Number(count.found),
          serverNow: now,
        },
      ];
    });
}
export function saveScrollDefinition(
  db: DatabaseSync,
  p: GuildPrincipal,
  input: unknown,
  target?: string,
): Record<string, unknown> & { id: string; archived: boolean } {
  admin(p);
  const v = scrollInput.parse(input);
  return mutateGuild(db, () => {
    const old = target
      ? db.prepare("SELECT id FROM guild_scrolls WHERE id=?").get(target)
      : null;
    if (target && !old) throw new GuildAuthError("scroll_not_found", 404);
    const key = target ?? guildId();
    if (old)
      db.prepare(
        "UPDATE guild_scrolls SET title=?,body=?,author=?,wiki_place=?,archived=?,updated_at=? WHERE id=?",
      ).run(
        v.title,
        v.body,
        v.author,
        v.wiki_place,
        Number(v.archived),
        new Date().toISOString(),
        key,
      );
    else
      db.prepare(
        "INSERT INTO guild_scrolls(id,title,body,author,wiki_place,archived) VALUES(?,?,?,?,?,?)",
      ).run(key, v.title, v.body, v.author, v.wiki_place, Number(v.archived));
    auditGuild(db, p, "save:scroll", "scroll", key, { domain: "event" });
    return {
      ...db.prepare("SELECT * FROM guild_scrolls WHERE id=?").get(key)!,
      id: key,
      archived: v.archived,
    };
  });
}
export function saveEvent(
  db: DatabaseSync,
  p: GuildPrincipal,
  input: unknown,
  target?: string,
  now = Date.now(),
): Record<string, unknown> & { id: string; published: boolean } {
  admin(p);
  const v = eventInput.parse(input);
  return mutateGuild(db, () => {
    const old = target
      ? db.prepare("SELECT * FROM guild_events WHERE id=?").get(target)
      : null;
    if (target && !old) throw new GuildAuthError("event_not_found", 404);
    const current = old
        ? db
            .prepare("SELECT * FROM guild_event_scrolls WHERE event=?")
            .all(target!)
        : [],
      key = target ?? guildId();
    if (
      old &&
      Date.parse(v.starts_at) !== Date.parse(String(old.starts_at)) &&
      db
        .prepare(
          "SELECT 1 FROM guild_scroll_discoveries d JOIN guild_event_scrolls i ON i.id=d.item WHERE i.event=? LIMIT 1",
        )
        .get(key)
    )
      throw new GuildAuthError("event_start_locked", 409);
    const pairs = (rows: { scroll: unknown; object_id: unknown }[]) =>
      JSON.stringify(rows.map((i) => [i.scroll, i.object_id]).sort());
    if (
      old &&
      eventState(old, now) === "active" &&
      pairs(current as { scroll: unknown; object_id: unknown }[]) !==
        pairs(v.items)
    )
      throw new GuildAuthError("event_items_locked", 409);
    for (const item of v.items)
      if (
        !db
          .prepare("SELECT 1 FROM guild_scrolls WHERE id=? AND archived=0")
          .get(item.scroll)
      )
        throw new GuildAuthError("scroll_unavailable", 409);
    const removed = current.filter(
      (i) =>
        !v.items.some(
          (n) => n.scroll === i.scroll && n.object_id === i.object_id,
        ),
    );
    if (removed.some((i) => i.first_profile))
      throw new GuildAuthError("discovered_scroll_locked", 409);
    const values = [
      v.title,
      new Date(v.starts_at).toISOString(),
      new Date(v.ends_at).toISOString(),
      Number(v.published),
      v.xp,
      v.first_bonus,
    ] as const;
    if (old)
      db.prepare(
        "UPDATE guild_events SET title=?,starts_at=?,ends_at=?,published=?,xp=?,first_bonus=?,updated_at=? WHERE id=?",
      ).run(...values, new Date().toISOString(), key);
    else
      db.prepare(
        "INSERT INTO guild_events(id,title,starts_at,ends_at,published,xp,first_bonus) VALUES(?,?,?,?,?,?,?)",
      ).run(key, ...values);
    for (const item of removed)
      db.prepare("DELETE FROM guild_event_scrolls WHERE id=?").run(item.id);
    for (const item of v.items)
      if (
        !current.some(
          (i) => i.scroll === item.scroll && i.object_id === item.object_id,
        )
      )
        db.prepare(
          "INSERT INTO guild_event_scrolls(id,event,scroll,object_id) VALUES(?,?,?,?)",
        ).run(guildId(), key, item.scroll, item.object_id);
    auditGuild(db, p, "save:event", "event", key, { domain: "event" });
    return {
      ...db.prepare("SELECT * FROM guild_events WHERE id=?").get(key)!,
      id: key,
      published: v.published,
    };
  });
}
/** Internal service only: caller must verify a Taverna server ticket before invoking. No member HTTP discovery route. */
export function discoverScrolls(
  db: DatabaseSync,
  memberId: string,
  objectId: string,
  now = Date.now(),
) {
  return mutateGuild(db, () => {
    const p = db
      .prepare("SELECT * FROM guild_members WHERE id=?")
      .get(memberId);
    if (!p || p.status !== "active" || p.role === "pending")
      throw new GuildAuthError("membership_pending", 403);
    const found: Record<string, unknown>[] = [];
    for (const item of db
      .prepare(
        "SELECT * FROM guild_event_scrolls WHERE object_id=? ORDER BY id",
      )
      .all(objectId)) {
      const event = db
        .prepare("SELECT * FROM guild_events WHERE id=?")
        .get(item.event)!;
      if (eventState(event, now) !== "active") continue;
      const previous = db
        .prepare(
          "SELECT * FROM guild_scroll_discoveries WHERE item=? AND member_id=?",
        )
        .get(item.id, memberId);
      if (previous) {
        found.push({
          ...previous,
          snapshot: JSON.parse(String(previous.snapshot)),
          first: Boolean(previous.first),
          saved: Boolean(previous.saved),
        });
        continue;
      }
      const first = !item.first_profile;
      let snapshot: unknown = JSON.parse(String(item.released || "null"));
      if (first) {
        const scroll = db
          .prepare(
            "SELECT title,body,author,wiki_place FROM guild_scrolls WHERE id=?",
          )
          .get(item.scroll)!;
        snapshot = {
          ...scroll,
          discoverer: p.character_name || p.display_name,
          released_at: new Date(now).toISOString(),
        };
        db.prepare(
          "UPDATE guild_event_scrolls SET first_profile=?,released=?,updated_at=? WHERE id=?",
        ).run(
          memberId,
          JSON.stringify(snapshot),
          new Date(now).toISOString(),
          item.id,
        );
      }
      if (!snapshot) throw new GuildAuthError("invalid_scroll_snapshot", 409);
      const key = guildId(),
        xp = Number(event.xp) + Number(first ? event.first_bonus : 0);
      db.prepare(
        "INSERT INTO guild_scroll_discoveries(id,item,member_id,snapshot,first,xp) VALUES(?,?,?,?,?,?)",
      ).run(
        key,
        item.id,
        memberId,
        JSON.stringify(snapshot),
        Number(first),
        xp,
      );
      creditGuildXp(db, {
        memberId,
        eventKey: "scroll:" + item.id,
        xp,
        score: 1,
        total: 1,
        domain: "event",
        type: "scroll",
        sourceId: key,
      });
      for (const achievement of first
        ? ["scrollfind00001", "scrollfirst0001"]
        : ["scrollfind00001"])
        if (
          db
            .prepare("SELECT 1 FROM guild_achievements WHERE id=? AND active=1")
            .get(achievement)
        )
          db.prepare(
            "INSERT INTO guild_member_achievements(id,member_id,achievement_id,awarded_at,notes,source_domain,source_event_key) VALUES(?,?,?,?,'Descoberta de pergaminho.','event',?) ON CONFLICT(member_id,achievement_id) DO NOTHING",
          ).run(
            guildId(),
            memberId,
            achievement,
            birthdayClock(new Date(now)).day,
            "scroll:" + item.id,
          );
      reconcileGuildJourney(db, memberId);
      found.push({
        ...db
          .prepare("SELECT * FROM guild_scroll_discoveries WHERE id=?")
          .get(key)!,
        snapshot,
        first,
        saved: false,
      });
    }
    return found;
  });
}
export function saveFoundScroll(
  db: DatabaseSync,
  p: GuildPrincipal,
  key: string,
) {
  member(p);
  return mutateGuild(db, () => {
    const result = db
      .prepare(
        "UPDATE guild_scroll_discoveries SET saved=1,updated_at=? WHERE id=? AND member_id=?",
      )
      .run(new Date().toISOString(), key, p.id);
    if (!result.changes) throw new GuildAuthError("discovery_not_found", 404);
    reconcileGuildJourney(db, p.id);
    return { ok: true };
  });
}
export function discoveryDto(row: Row) {
  return {
    ...row,
    first: Boolean(row.first),
    saved: Boolean(row.saved),
    snapshot: JSON.parse(String(row.snapshot || "null")),
  };
}
export function ownScrollArchive(db: DatabaseSync, p: GuildPrincipal) {
  member(p);
  return db
    .prepare(
      "SELECT * FROM guild_scroll_discoveries WHERE member_id=? ORDER BY created_at,id LIMIT 10000",
    )
    .all(p.id)
    .map(discoveryDto);
}
export function eventAdministration(db: DatabaseSync, p: GuildPrincipal) {
  admin(p);
  const select = (table: string) =>
    db
      .prepare(`SELECT * FROM ${table} ORDER BY created_at,id LIMIT 10000`)
      .all();
  return {
    catalog: eventCatalog,
    scrolls: select("guild_scrolls").map((r) => ({
      ...r,
      archived: Boolean(r.archived),
    })),
    events: select("guild_events").map((r) => ({
      ...r,
      published: Boolean(r.published),
    })),
    items: select("guild_event_scrolls").map((r) => ({
      ...r,
      released: JSON.parse(String(r.released || "null")),
    })),
    finds: select("guild_scroll_discoveries").map(discoveryDto),
    members: db
      .prepare(
        "SELECT id,COALESCE(NULLIF(character_name,''),display_name) AS name FROM guild_members ORDER BY id LIMIT 10000",
      )
      .all(),
    quests: select("guild_manual_quests").map((r) => ({
      ...r,
      published: Boolean(r.published),
    })),
    submissions: select("guild_manual_submissions").map((r) => ({
      ...r,
      revoked: Boolean(r.revoked),
    })),
    audit: db
      .prepare(
        "SELECT id,actor_id,action,target_id,details,created_at FROM guild_audit_log WHERE domain IN ('event','mission') ORDER BY created_at DESC,id DESC LIMIT 100",
      )
      .all()
      .map((r) => ({ ...r, details: JSON.parse(String(r.details || "null")) })),
  };
}
export function eventParticipation(db: DatabaseSync, p: GuildPrincipal) {
  admin(p);
  return db
    .prepare(
      "SELECT id,COALESCE(NULLIF(character_name,''),display_name) AS name,xp FROM guild_members WHERE status='active' ORDER BY id LIMIT 10000",
    )
    .all()
    .map((row) => {
      const logs = db
          .prepare(
            "SELECT event_key,score FROM guild_xp_ledger l WHERE member_id=? AND reversal_of IS NULL AND NOT EXISTS(SELECT 1 FROM guild_xp_ledger r WHERE r.reversal_of=l.id)",
          )
          .all(row.id),
        words = logs.filter(
          (l) =>
            String(l.event_key).startsWith("palavra@") && Number(l.score) > 0,
        );
      const finds = db
        .prepare(
          "SELECT count(*) AS total,COALESCE(sum(first),0) AS first FROM guild_scroll_discoveries WHERE member_id=?",
        )
        .get(row.id)!;
      const quests = db
        .prepare(
          "SELECT count(*) AS total,COALESCE(sum(revoked),0) AS revoked FROM guild_manual_submissions WHERE member_id=?",
        )
        .get(row.id)!;
      const games = db
          .prepare(
            "SELECT game,count(*) AS n FROM guild_game_plays WHERE member_id=? AND finished=1 GROUP BY game",
          )
          .all(row.id),
        count = (key: string) =>
          Number(games.find((g) => g.game === key)?.n || 0);
      return {
        ...row,
        id: String(row.id),
        scrolls: Number(finds.total),
        first: Number(finds.first),
        words: words.length,
        wordAttempts: words.reduce((n, l) => n + 7 - Number(l.score), 0),
        games: games.reduce((n, g) => n + Number(g.n), 0),
        wordGames: count("palavra"),
        challenges: count("desafio"),
        trivia: count("trivia"),
        quotes: count("quem-disse"),
        quests: Number(quests.total) - Number(quests.revoked),
        revoked: Number(quests.revoked),
        completions: logs.filter((l) => Number(l.score) > 0).length,
      };
    });
}
