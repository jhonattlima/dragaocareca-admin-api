import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { z } from "zod";
import { GuildAuthError, type GuildPrincipal } from "./auth";
import { birthdayClock } from "./birthdays";
import { guildId, mutateGuild } from "./transactions";
import {
  creditGuildXp,
  reverseGuildXp,
  reconcileGuildJourney,
} from "./progression";
import { requireGuildUpload } from "./uploads";
import { auditGuild } from "./community";
const instant = z
  .union([z.iso.datetime({ offset: true }), z.literal(""), z.null()])
  .optional()
  .transform((value) => (value ? new Date(value).toISOString() : null));
export const manualQuestInput = z
  .object({
    title: z.string().trim().min(1).max(160),
    description: z.string().trim().min(1).max(10000),
    proof: z.enum(["none", "text", "photo"]),
    audience: z.enum(["all", "guilder"]),
    repeat: z.enum(["once", "daily", "weekly", "interval"]),
    interval_hours: z.number().int().min(1).max(87600).default(24),
    xp: z.number().int().min(0).max(10000),
    starts_at: instant,
    ends_at: instant,
    published: z.boolean(),
    image_file_id: z.string().min(1).max(128).nullable().optional(),
  })
  .strict()
  .refine(
    (value) =>
      !value.starts_at || !value.ends_at || value.ends_at > value.starts_at,
    "invalid_period",
  );
export const manualSubmissionInput = z
  .object({
    quest: z.string().min(1).max(128),
    text: z.string().trim().max(3000).default(""),
    photo_file_id: z.string().min(1).max(128).optional(),
  })
  .strict();
function member(principal: GuildPrincipal) {
  if (principal.status !== "active" || principal.role === "pending")
    throw new GuildAuthError("membership_pending", 403);
}
function admin(principal: GuildPrincipal) {
  member(principal);
  if (principal.role !== "admin")
    throw new GuildAuthError("guild_admin_required", 403);
}
function available(
  quest: Record<string, SQLInputValue>,
  principal: GuildPrincipal,
  now: number,
) {
  return (
    Boolean(quest.published) &&
    (!quest.starts_at || Date.parse(String(quest.starts_at)) <= now) &&
    (!quest.ends_at || Date.parse(String(quest.ends_at)) > now) &&
    (quest.audience === "all" || ["guilder", "admin"].includes(principal.role))
  );
}
export const manualQuestDto = (
  row: Record<string, SQLInputValue>,
): Record<string, unknown> & { id: string; published: boolean } => ({
  ...row,
  id: String(row.id),
  published: Boolean(row.published),
});
export const manualSubmissionDto = (
  row: Record<string, SQLInputValue>,
): Record<string, unknown> & { id: string; xp: number; revoked: boolean } => ({
  ...row,
  id: String(row.id),
  xp: Number(row.xp),
  revoked: Boolean(row.revoked),
});
export function listManualQuests(
  db: DatabaseSync,
  principal: GuildPrincipal,
  limit: number,
  offset: number,
  now = Date.now(),
) {
  member(principal);
  const rows = db
    .prepare("SELECT * FROM guild_manual_quests ORDER BY created_at,id")
    .all();
  return {
    items: rows
      .filter((row) => available(row, principal, now))
      .slice(offset, offset + limit)
      .map(manualQuestDto),
    limit,
    offset,
  };
}
export function getManualQuest(
  db: DatabaseSync,
  principal: GuildPrincipal,
  id: string,
  now = Date.now(),
) {
  member(principal);
  const row = db
    .prepare("SELECT * FROM guild_manual_quests WHERE id=?")
    .get(id);
  if (!row || (principal.role !== "admin" && !available(row, principal, now)))
    throw new GuildAuthError("quest_unavailable", 404);
  return manualQuestDto(row);
}
export function getManualSubmission(
  db: DatabaseSync,
  principal: GuildPrincipal,
  id: string,
) {
  member(principal);
  const row = db
    .prepare(
      "SELECT * FROM guild_manual_submissions WHERE id=? AND (member_id=? OR ?=1)",
    )
    .get(id, principal.id, Number(principal.role === "admin"));
  if (!row) throw new GuildAuthError("submission_unavailable", 404);
  return manualSubmissionDto(row);
}
export function saveManualQuest(
  db: DatabaseSync,
  principal: GuildPrincipal,
  input: unknown,
  id?: string,
) {
  admin(principal);
  const value = manualQuestInput.parse(input);
  return mutateGuild(db, () => {
    const previous = id
      ? db.prepare("SELECT * FROM guild_manual_quests WHERE id=?").get(id)
      : null;
    if (id && !previous) throw new GuildAuthError("quest_not_found", 404);
    if (value.image_file_id && value.image_file_id !== previous?.image_file_id)
      requireGuildUpload(db, value.image_file_id, principal.id, "quest");
    const target = id ?? guildId(),
      entries = Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .map(
          ([key, value]) =>
            [key, typeof value === "boolean" ? Number(value) : value] as [
              string,
              SQLInputValue,
            ],
        );
    if (previous)
      db.prepare(
        `UPDATE guild_manual_quests SET ${entries.map(([key]) => '"' + key + '"=?').join(",")},updated_at=? WHERE id=?`,
      ).run(...entries.map(([, v]) => v), new Date().toISOString(), target);
    else
      db.prepare(
        `INSERT INTO guild_manual_quests(id,${entries.map(([key]) => '"' + key + '"').join(",")}) VALUES(?,${entries.map(() => "?").join(",")})`,
      ).run(target, ...entries.map(([, v]) => v));
    auditGuild(db, principal, "save:quest", "manual-quest", target, {
      domain: "mission",
    });
    return manualQuestDto(
      db.prepare("SELECT * FROM guild_manual_quests WHERE id=?").get(target)!,
    );
  });
}
export function manualCycle(repeat: string, now: number) {
  const day =
    Date.parse(birthdayClock(new Date(now)).day + "T00:00:00Z") / 86400000;
  return repeat === "once"
    ? "once"
    : repeat === "daily"
      ? String(day)
      : repeat === "weekly"
        ? String(Math.floor((day + 3) / 7))
        : String(now);
}
export function submitManualQuest(
  db: DatabaseSync,
  principal: GuildPrincipal,
  input: unknown,
  now = Date.now(),
) {
  member(principal);
  const value = manualSubmissionInput.parse(input);
  return mutateGuild(db, () => {
    const quest = db
      .prepare("SELECT * FROM guild_manual_quests WHERE id=?")
      .get(value.quest);
    if (!quest || !available(quest, principal, now))
      throw new GuildAuthError("quest_unavailable", 403);
    const previous = db
        .prepare(
          "SELECT cycle,created_at FROM guild_manual_submissions WHERE quest=? AND member_id=? ORDER BY created_at DESC,id",
        )
        .all(value.quest, principal.id),
      cycle = manualCycle(String(quest.repeat), now);
    if (
      quest.repeat === "interval" &&
      previous[0] &&
      now - Date.parse(String(previous[0].created_at)) <
        Number(quest.interval_hours) * 3600000
    )
      throw new GuildAuthError("quest_interval", 409);
    if (previous.some((row) => row.cycle === cycle))
      throw new GuildAuthError("quest_already_submitted", 409);
    if (
      (quest.proof === "text" && !value.text) ||
      (quest.proof === "photo" && !value.photo_file_id)
    )
      throw new GuildAuthError("proof_required", 400);
    if (value.photo_file_id) {
      requireGuildUpload(db, value.photo_file_id, principal.id, "manual");
      if (
        db
          .prepare(
            "SELECT 1 FROM guild_manual_submissions WHERE photo_file_id=?",
          )
          .get(value.photo_file_id)
      )
        throw new GuildAuthError("proof_already_used", 409);
    }
    const id = guildId(),
      xp = Math.trunc(Number(quest.xp)),
      at = new Date(now).toISOString();
    db.prepare(
      "INSERT INTO guild_manual_submissions(id,quest,member_id,text,photo_file_id,cycle,xp,revoked,created_at,updated_at) VALUES(?,?,?,?,?,?,?,0,?,?)",
    ).run(
      id,
      value.quest,
      principal.id,
      value.text,
      value.photo_file_id ?? null,
      cycle,
      xp,
      at,
      at,
    );
    creditGuildXp(db, {
      memberId: principal.id,
      eventKey: "manual:" + id,
      xp,
      score: 1,
      total: 1,
      domain: "mission",
      type: "manual-quest",
      sourceId: id,
    });
    reconcileGuildJourney(db, principal.id);
    return manualSubmissionDto(
      db.prepare("SELECT * FROM guild_manual_submissions WHERE id=?").get(id)!,
    );
  });
}
export function revokeManualQuest(
  db: DatabaseSync,
  principal: GuildPrincipal,
  id: string,
  input: unknown,
) {
  admin(principal);
  const value = z
    .object({ reason: z.string().trim().min(1).max(1000) })
    .strict()
    .parse(input);
  return mutateGuild(db, () => {
    const submission = db
      .prepare("SELECT * FROM guild_manual_submissions WHERE id=?")
      .get(id);
    if (!submission) throw new GuildAuthError("submission_unavailable", 404);
    if (submission.revoked) return { ok: true, already: true };
    const grant = db
      .prepare(
        "SELECT id FROM guild_xp_ledger WHERE member_id=? AND event_key=?",
      )
      .get(String(submission.member_id), "manual:" + id);
    if (!grant) throw new GuildAuthError("xp_grant_missing", 409);
    reverseGuildXp(db, String(grant.id), principal.id, value.reason);
    db.prepare(
      "UPDATE guild_manual_submissions SET revoked=1,reason=?,updated_at=? WHERE id=?",
    ).run(value.reason, new Date().toISOString(), id);
    auditGuild(db, principal, "revoke:quest", "manual-submission", id, {
      domain: "mission",
      details: { xp: Number(submission.xp), reason: value.reason },
    });
    return { ok: true, already: false };
  });
}
