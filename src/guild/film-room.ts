import { createHash } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { z } from "zod";
import { GuildAuthError, type GuildPrincipal } from "./auth";
import { guildId, mutateGuild } from "./transactions";
import { publicFileUrl } from "./members";
import { safeImage } from "./community";
type Row = Record<string, SQLInputValue>;
const phases = ["antes", "durante", "depois"] as const;
const reactions = ["🍿", "😂", "😭", "🤯", "🐉"] as const;
const text = (value: unknown) => (typeof value === "string" ? value : "");
const number = (value: unknown) => Number(value) || 0;
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const parse = (value: unknown) => {
  try {
    return object(JSON.parse(text(value)));
  } catch {
    return {};
  }
};
const image = (value: unknown) =>
  safeImage.safeParse(value).success ? text(value) : "";
function person(db: DatabaseSync, id: string) {
  const row = db
    .prepare(
      "SELECT display_name,character_name,avatar_file_id,avatar_url,emblem,role FROM guild_members WHERE id=? AND status='active'",
    )
    .get(id);
  return row
    ? {
        name: text(row.display_name),
        character: text(row.character_name),
        avatar:
          publicFileUrl(row.avatar_file_id, row.avatar_url) ??
          image(row.avatar_url),
        emblem: text(row.emblem),
        role: text(row.role),
      }
    : null;
}
function findFilm(db: DatabaseSync, slug: string) {
  const film = db.prepare("SELECT * FROM guild_films WHERE slug=?").get(slug);
  if (!film) throw new GuildAuthError("film_not_found", 404);
  return film;
}
const session = (db: DatabaseSync, film: string) =>
  db.prepare("SELECT * FROM guild_film_sessions WHERE film_id=?").get(film);
const watcher = (db: DatabaseSync, film: string, member: string) =>
  db
    .prepare(
      "SELECT * FROM guild_film_watchers WHERE film_id=? AND member_id=?",
    )
    .get(film, member);
const reviews = (db: DatabaseSync, film: string) =>
  db
    .prepare(
      "SELECT r.* FROM guild_film_reviews r JOIN guild_members m ON m.id=r.member_id WHERE r.film_id=? AND m.status='active' AND m.role IN ('guilder','admin') ORDER BY r.updated_at DESC,r.id",
    )
    .all(film);
const average = (rows: Row[]) =>
  rows.length
    ? Math.round(
        (rows.reduce((sum, row) => sum + number(row.rating), 0) / rows.length) *
          10,
      ) / 10
    : null;
function card(db: DatabaseSync, film: Row) {
  const span = session(db, String(film.id)),
    meta = parse(film.meta);
  return {
    id: String(film.id),
    slug: text(film.slug),
    title: text(film.title),
    year: number(film.year),
    poster:
      publicFileUrl(film.poster_file_id, film.poster_url) ?? image(meta.poster),
    backdrop: image(meta.backdrop),
    synopsis: text(film.synopsis) || text(meta.overview),
    tagline: text(meta.tagline),
    runtime: number(film.runtime) || number(meta.runtime),
    genres: Array.isArray(meta.genres) ? meta.genres : [],
    director: Array.isArray(meta.director) ? meta.director : [],
    cast: Array.isArray(meta.cast) ? meta.cast : [],
    status: text(span?.status) || "proximo",
    deadline: text(span?.watch_deadline),
    discussion: text(span?.discussion_date),
    since: text(span?.created_at) || text(film.created_at),
    pickedBy: text(span?.selected_by),
    pitch: text(span?.pitch),
    picker: span?.selected_by ? person(db, String(span.selected_by)) : null,
    watch: meta.fetched
      ? { link: image(meta.link), providers: object(meta.providers) }
      : null,
  };
}
export function guildFilmShelf(db: DatabaseSync, principal: GuildPrincipal) {
  const films = db
    .prepare("SELECT * FROM guild_films ORDER BY created_at DESC,id")
    .all();
  return {
    films: films.map((film) => {
      const item = card(db, film),
        scores = reviews(db, String(film.id)),
        mine = watcher(db, String(film.id), principal.id);
      const talk = db
        .prepare(
          "SELECT member_id,created_at FROM guild_film_discussions WHERE film_id=? AND removed=0",
        )
        .all(String(film.id));
      return {
        ...item,
        average: average(scores),
        ratings: scores.length,
        talk: talk.length,
        fresh: mine?.seen
          ? talk.filter(
              (row) =>
                row.member_id !== principal.id &&
                String(row.created_at) > String(mine.seen),
            ).length
          : 0,
        me: mine
          ? {
              minute: number(mine.minute),
              finished: Boolean(mine.finished),
              visited: Boolean(mine.seen),
            }
          : null,
        rated: scores.some((row) => row.member_id === principal.id),
      };
    }),
    tmdb: false,
  };
}
export function guildFilmRoom(
  db: DatabaseSync,
  principal: GuildPrincipal,
  slug: string,
  requestedVersion = "",
) {
  const film = findFilm(db, slug),
    filmId = String(film.id),
    item = card(db, film),
    mine = watcher(db, filmId, principal.id),
    talk = db
      .prepare(
        "SELECT * FROM guild_film_discussions WHERE film_id=? ORDER BY created_at,id",
      )
      .all(filmId),
    scores = reviews(db, filmId);
  const people: Record<string, ReturnType<typeof person>> = {};
  const who = (id: string) => {
    if (!(id in people)) people[id] = person(db, id);
    return people[id];
  };
  const replies = new Set(
    talk.map((row) => text(row.reply_to)).filter(Boolean),
  );
  const messages = talk
    .filter(
      (row) =>
        who(String(row.member_id)) &&
        (!row.removed || replies.has(String(row.id))),
    )
    .map((row) => {
      const reacted = parse(row.reactions),
        counts: Record<string, number> = {},
        picked: string[] = [];
      for (const emoji of reactions) {
        const list = Array.isArray(reacted[emoji])
          ? (reacted[emoji] as unknown[])
          : [];
        if (list.length) counts[emoji] = list.length;
        if (list.includes(principal.id)) picked.push(emoji);
      }
      return {
        id: String(row.id),
        by: String(row.member_id),
        body: row.removed ? "" : text(row.body),
        removed: Boolean(row.removed),
        phase: text(row.phase),
        moment: number(row.moment),
        reply: text(row.reply_to),
        guilder: Boolean(row.as_guilder),
        reactions: counts,
        picked,
        at: text(row.created_at),
      };
    });
  const verdicts = scores
    .filter((row) => who(String(row.member_id)))
    .map((row) => ({
      by: String(row.member_id),
      rating: number(row.rating),
      comment: text(row.comment),
      at: text(row.updated_at),
    }));
  who(principal.id);
  const result = {
    film: { ...item, people, average: average(scores), ratings: scores.length },
    messages,
    verdicts,
    reactions: [...reactions],
    open: { antes: true, durante: true, depois: true },
    me: {
      id: principal.id,
      canTalk: principal.role !== "pending",
      canRate: ["guilder", "admin"].includes(principal.role),
      isAdmin: principal.role === "admin",
      minute: number(mine?.minute),
      finished: Boolean(mine?.finished),
      seen: text(mine?.seen),
    },
  };
  const version = createHash("sha256")
    .update(JSON.stringify(result))
    .digest("hex")
    .slice(0, 32);
  return requestedVersion === version
    ? { version, same: true }
    : { version, ...result };
}
function bookmark(
  db: DatabaseSync,
  filmId: string,
  memberId: string,
  values: { minute?: number; finished?: boolean; seen?: string },
) {
  const old = watcher(db, filmId, memberId),
    now = new Date().toISOString();
  db.prepare(
    "INSERT INTO guild_film_watchers(id,film_id,member_id,minute,finished,seen,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(film_id,member_id) DO UPDATE SET minute=excluded.minute,finished=excluded.finished,seen=excluded.seen,updated_at=excluded.updated_at",
  ).run(
    guildId(),
    filmId,
    memberId,
    values.minute ?? number(old?.minute),
    Number(values.finished ?? Boolean(old?.finished)),
    values.seen ?? text(old?.seen),
    now,
  );
}
const move = z.discriminatedUnion("action", [
  z.object({ action: z.literal("seen") }).strict(),
  z
    .object({
      action: z.literal("progress"),
      minute: z.number().finite().optional(),
      finished: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("say"),
      body: z.string().max(1000),
      phase: z.enum(phases).default("antes"),
      moment: z.number().finite().optional(),
      reply_to: z.string().max(128).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("react"),
      id: z.string().min(1).max(128),
      emoji: z.enum(reactions),
    })
    .strict(),
  z
    .object({ action: z.literal("remove"), id: z.string().min(1).max(128) })
    .strict(),
]);
export function actGuildFilm(
  db: DatabaseSync,
  principal: GuildPrincipal,
  slug: string,
  input: unknown,
) {
  const action = move.parse(input);
  return mutateGuild(db, () => {
    const film = findFilm(db, slug),
      filmId = String(film.id),
      runtime = number(film.runtime) || number(parse(film.meta).runtime) || 600;
    const clamp = (value: number) =>
      Math.min(Math.max(0, Math.round(value)), runtime, 600);
    if (action.action === "seen")
      bookmark(db, filmId, principal.id, { seen: new Date().toISOString() });
    else if (action.action === "progress")
      bookmark(db, filmId, principal.id, {
        ...(action.minute === undefined
          ? {}
          : { minute: clamp(action.minute) }),
        ...(action.finished === undefined ? {} : { finished: action.finished }),
      });
    else if (action.action === "say") {
      if (principal.role === "pending")
        throw new GuildAuthError("membership_pending", 403);
      const body = action.body
        .replace(/\r/g, "")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
      if (!body || body.length > 600)
        throw new GuildAuthError("invalid_message", 400);
      let phase: (typeof phases)[number] = action.phase,
        moment = phase === "durante" ? clamp(action.moment ?? 0) : 0;
      let parent: Row | undefined;
      if (action.reply_to) {
        parent = db
          .prepare(
            "SELECT * FROM guild_film_discussions WHERE id=? AND film_id=? AND removed=0",
          )
          .get(action.reply_to, filmId);
        if (!parent) throw new GuildAuthError("reply_unavailable", 400);
        const parentPhase = text(parent.phase) as (typeof phases)[number];
        if (phases.indexOf(parentPhase) > phases.indexOf(phase)) {
          phase = parentPhase;
          moment = number(parent.moment);
        } else if (phase === "durante" && parentPhase === "durante")
          moment = Math.max(moment, number(parent.moment));
      }
      const recent = db
        .prepare(
          "SELECT created_at FROM guild_film_discussions WHERE member_id=? AND created_at>=? ORDER BY created_at DESC LIMIT 301",
        )
        .all(principal.id, new Date(Date.now() - 86400000).toISOString());
      if (
        recent.length >= 300 ||
        (recent[0] &&
          Date.now() - Date.parse(String(recent[0].created_at)) < 4000)
      )
        throw new GuildAuthError("message_rate_limited", 429);
      const id = guildId();
      db.prepare(
        "INSERT INTO guild_film_discussions(id,film_id,member_id,body,phase,moment,as_guilder,reactions,removed,reply_to) VALUES(?,?,?,?,?,?,?,'{}',0,?)",
      ).run(
        id,
        filmId,
        principal.id,
        body,
        phase,
        moment,
        Number(["guilder", "admin"].includes(principal.role)),
        parent ? String(parent.id) : null,
      );
      const mark = watcher(db, filmId, principal.id);
      if (phase === "depois" && !mark?.finished)
        bookmark(db, filmId, principal.id, { finished: true });
      else if (
        phase === "durante" &&
        !mark?.finished &&
        number(mark?.minute) < moment
      )
        bookmark(db, filmId, principal.id, { minute: moment });
    } else {
      const row = db
        .prepare(
          "SELECT * FROM guild_film_discussions WHERE id=? AND film_id=?",
        )
        .get(action.id, filmId);
      if (!row) throw new GuildAuthError("message_unavailable", 404);
      if (action.action === "remove") {
        if (row.member_id !== principal.id && principal.role !== "admin")
          throw new GuildAuthError("message_not_owned", 403);
        db.prepare(
          "UPDATE guild_film_discussions SET removed=1,updated_at=? WHERE id=?",
        ).run(new Date().toISOString(), action.id);
      } else {
        if (principal.role === "pending")
          throw new GuildAuthError("membership_pending", 403);
        if (row.removed) throw new GuildAuthError("message_unavailable", 404);
        const reacted = parse(row.reactions),
          old = Array.isArray(reacted[action.emoji])
            ? (reacted[action.emoji] as unknown[])
            : [],
          next = old.filter((id) => id !== principal.id);
        if (next.length === old.length) next.push(principal.id);
        if (next.length) reacted[action.emoji] = next;
        else delete reacted[action.emoji];
        db.prepare(
          "UPDATE guild_film_discussions SET reactions=?,updated_at=? WHERE id=?",
        ).run(JSON.stringify(reacted), new Date().toISOString(), action.id);
      }
    }
    return guildFilmRoom(db, principal, slug);
  });
}

export { move as guildFilmActionInput };
