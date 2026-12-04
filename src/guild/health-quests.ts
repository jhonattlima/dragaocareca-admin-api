import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { GuildAuthError, type GuildPrincipal } from "./auth";
import { birthdayClock } from "./birthdays";
import { guildId, mutateGuild } from "./transactions";
import { requireGuildUpload } from "./uploads";
import { reconcileGuildJourney, creditGuildXp } from "./progression";
export const healthInput = z
  .object({
    photo_file_id: z.string().min(1).max(128),
    shared: z.boolean().default(false),
  })
  .strict();
export const healthKinds = ["fruit", "blood"] as const;
export function nextBloodDay(day: string) {
  const valid = z.iso.date().safeParse(day);
  if (!valid.success) return "";
  const [year, month, date] = day.split("-").map(Number),
    target = new Date(Date.UTC(year!, month! - 1 + 3, 1));
  target.setUTCDate(
    Math.min(
      date!,
      new Date(
        Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
      ).getUTCDate(),
    ),
  );
  return target.toISOString().slice(0, 10);
}
function visible(principal: GuildPrincipal) {
  if (principal.status !== "active" || principal.role === "pending")
    throw new GuildAuthError("membership_pending", 403);
}
export function getHealthProof(
  db: DatabaseSync,
  principal: GuildPrincipal,
  id: string,
) {
  visible(principal);
  const row = db
    .prepare(
      "SELECT * FROM guild_health_submissions WHERE id=? AND (member_id=? OR shared=1 OR ?=1)",
    )
    .get(id, principal.id, Number(principal.role === "admin"));
  if (!row) throw new GuildAuthError("proof_unavailable", 404);
  return { ...row, shared: Boolean(row.shared) };
}
export function listHealthProofs(
  db: DatabaseSync,
  principal: GuildPrincipal,
  input: unknown,
) {
  visible(principal);
  const query = z
    .object({
      kind: z.enum(healthKinds).optional(),
      member_id: z.string().max(128).optional(),
      day: z.iso.date().optional(),
      shared: z.enum(["true", "false"]).optional(),
      limit: z.coerce.number().int().min(1).max(100).default(100),
      offset: z.coerce.number().int().min(0).max(10000).default(0),
    })
    .parse(input);
  const items = db
    .prepare(
      "SELECT * FROM guild_health_submissions WHERE (member_id=? OR shared=1 OR ?=1) AND (? IS NULL OR kind=?) AND (? IS NULL OR member_id=?) AND (? IS NULL OR day=?) AND (? IS NULL OR shared=?) ORDER BY day DESC,id LIMIT ? OFFSET ?",
    )
    .all(
      principal.id,
      Number(principal.role === "admin"),
      query.kind ?? null,
      query.kind ?? null,
      query.member_id ?? null,
      query.member_id ?? null,
      query.day ?? null,
      query.day ?? null,
      query.shared === undefined ? null : Number(query.shared === "true"),
      query.shared === undefined ? null : Number(query.shared === "true"),
      query.limit,
      query.offset,
    )
    .map((row) => ({ ...row, shared: Boolean(row.shared) }));
  return { items, limit: query.limit, offset: query.offset };
}
export function submitHealthProof(
  db: DatabaseSync,
  principal: GuildPrincipal,
  kind: (typeof healthKinds)[number],
  input: unknown,
  now = new Date(),
) {
  visible(principal);
  const value = healthInput.parse(input),
    day = birthdayClock(now).day,
    xp = kind === "fruit" ? 5 : 75,
    eventKey = (kind === "fruit" ? "fruta@" : "sangue@") + day;
  return mutateGuild(db, () => {
    const existing = db
        .prepare(
          "SELECT id,next_eligible_day FROM guild_health_submissions WHERE member_id=? AND kind=? AND day=?",
        )
        .get(principal.id, kind, day),
      paid = db
        .prepare(
          "SELECT 1 FROM guild_xp_ledger WHERE member_id=? AND event_key=?",
        )
        .get(principal.id, eventKey);
    if (existing || paid)
      return {
        already: true,
        xp,
        id: existing ? String(existing.id) : null,
        ...(kind === "blood"
          ? { next_day: existing?.next_eligible_day ?? nextBloodDay(day) }
          : {}),
      };
    requireGuildUpload(db, value.photo_file_id, principal.id, kind);
    if (
      db
        .prepare("SELECT 1 FROM guild_health_submissions WHERE photo_file_id=?")
        .get(value.photo_file_id)
    )
      throw new GuildAuthError("proof_already_used", 409);
    if (kind === "blood") {
      const latest = db
        .prepare(
          "SELECT day,next_eligible_day FROM guild_health_submissions WHERE member_id=? AND kind='blood' ORDER BY day DESC,id LIMIT 1",
        )
        .get(principal.id);
      if (
        latest &&
        day <
          String(latest.next_eligible_day || nextBloodDay(String(latest.day)))
      )
        throw new GuildAuthError("health_reward_cooldown", 409);
    }
    const id = guildId(),
      next = kind === "blood" ? nextBloodDay(day) : null;
    db.prepare(
      "INSERT INTO guild_health_submissions(id,member_id,kind,day,photo_file_id,shared,next_eligible_day) VALUES(?,?,?,?,?,?,?)",
    ).run(
      id,
      principal.id,
      kind,
      day,
      value.photo_file_id,
      Number(value.shared),
      next,
    );
    creditGuildXp(db, {
      memberId: principal.id,
      eventKey,
      xp,
      score: 1,
      total: 1,
      domain: "mission",
      type: "health-" + kind,
      sourceId: id,
    });
    reconcileGuildJourney(db, principal.id);
    return { already: false, xp, id, ...(next ? { next_day: next } : {}) };
  });
}
