import { z } from "zod";
import type { DatabaseSync } from "node:sqlite";
import { GuildAuthError, type GuildPrincipal } from "./auth";
import { guildId, mutateGuild } from "./transactions";
export function birthdayClock(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)!.value;
  return {
    day: [get("year"), get("month"), get("day")].join("-"),
    md: [get("month"), get("day")].join("-"),
    year: Number(get("year")),
    hour: Number(get("hour")),
  };
}
export function validBirthday(value: string) {
  if (!/^\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date("2000-" + value + "T12:00:00Z");
  return Number.isFinite(+date) && date.toISOString().slice(5, 10) === value;
}
export function guildBirthdays(db: DatabaseSync) {
  const at = birthdayClock(),
    people = db
      .prepare(
        "SELECT id,slug,character_name,display_name,birthday_md FROM guild_members WHERE status='active' AND role IN ('guilder','admin','teleouvinte') AND birthday_md IS NOT NULL AND birthday_md<>'' AND birthday_hidden=0 ORDER BY birthday_md,display_name,id",
      )
      .all()
      .map((row) => ({
        id: String(row.id),
        slug: String(row.slug),
        name: String(row.character_name || row.display_name),
        md: String(row.birthday_md),
      }));
  return {
    people,
    today: people.filter((person) => person.md === at.md),
    day: at.day,
  };
}
export function setGuildBirthday(
  db: DatabaseSync,
  principal: GuildPrincipal,
  input: unknown,
) {
  const value = z
    .object({
      md: z
        .string()
        .max(5)
        .refine((md) => !md || validBirthday(md), "invalid_birthday"),
      hidden: z.boolean(),
    })
    .strict()
    .parse(input);
  db.prepare(
    "UPDATE guild_members SET birthday_md=?,birthday_hidden=?,updated_at=? WHERE id=?",
  ).run(value.md, Number(value.hidden), new Date().toISOString(), principal.id);
  return { ok: true };
}
export function listBirthdayWishes(
  db: DatabaseSync,
  limit: number,
  offset: number,
  recipient?: string,
) {
  return db
    .prepare(
      "SELECT w.* FROM guild_birthday_wishes w JOIN guild_members r ON r.id=w.recipient JOIN guild_members a ON a.id=w.author WHERE r.status='active' AND r.role IN ('admin','guilder','teleouvinte') AND r.birthday_hidden=0 AND a.status='active' AND a.role IN ('admin','guilder','teleouvinte') AND (? IS NULL OR w.recipient=?) ORDER BY w.year DESC,w.created_at DESC,w.id LIMIT ? OFFSET ?",
    )
    .all(recipient ?? null, recipient ?? null, limit, offset);
}
export function saveBirthdayWish(
  db: DatabaseSync,
  principal: GuildPrincipal,
  input: unknown,
) {
  const value = z
    .object({
      recipient: z.string().max(128).default(""),
      body: z.string().max(1000).default(""),
      remove: z.string().max(128).default(""),
    })
    .strict()
    .parse(input);
  if (principal.role === "pending")
    throw new GuildAuthError("membership_pending", 403);
  return mutateGuild(db, () => {
    if (value.remove) {
      const wish = db
        .prepare(
          "SELECT author,recipient FROM guild_birthday_wishes WHERE id=?",
        )
        .get(value.remove);
      if (!wish) throw new GuildAuthError("wish_not_found", 404);
      if (
        wish.author !== principal.id &&
        wish.recipient !== principal.id &&
        principal.role !== "admin"
      )
        throw new GuildAuthError("wish_not_owned", 403);
      db.prepare("DELETE FROM guild_birthday_wishes WHERE id=?").run(
        value.remove,
      );
      return { ok: true };
    }
    const at = birthdayClock(),
      target = db
        .prepare(
          "SELECT id FROM guild_members WHERE id=? AND status='active' AND role IN ('admin','guilder','teleouvinte') AND birthday_hidden=0 AND birthday_md=?",
        )
        .get(value.recipient, at.md);
    if (!target || target.id === principal.id)
      throw new GuildAuthError("birthday_wall_closed", 400);
    const body = value.body
      .replace(/\r/g, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    if (!body || body.length > 600)
      throw new GuildAuthError("invalid_message", 400);
    db.prepare(
      "INSERT INTO guild_birthday_wishes(id,recipient,author,year,body) VALUES(?,?,?,?,?) ON CONFLICT(recipient,author,year) DO UPDATE SET body=excluded.body",
    ).run(guildId(), value.recipient, principal.id, at.year, body);
    return { ok: true };
  });
}
