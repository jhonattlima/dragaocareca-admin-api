import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { z } from "zod";
import { GuildAuthError, ownGuildProfile, type GuildPrincipal } from "./auth";
import { auditGuild } from "./community";
import { guildId, mutateGuild } from "./transactions";

export const memberInput = z
  .object({
    display_name: z.string().trim().min(1).max(80),
    slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,99}$/),
    role: z.enum(["pending", "teleouvinte", "guilder", "admin"]),
    status: z.enum(["active", "blocked"]),
    level: z.number().int().min(0).max(20),
    support_months_prior: z.number().int().min(0).max(1200),
    sheet_sealed: z.boolean(),
    is_host: z.boolean(),
    phone: z
      .string()
      .regex(/^\+[1-9]\d{9,14}$/)
      .or(z.literal(""))
      .optional(),
    email: z.email().max(254).optional(),
    tavern_character: z
      .string()
      .regex(/^[a-z0-9-]{0,30}$/)
      .optional(),
  })
  .strict();
function admin(principal: GuildPrincipal) {
  if (principal.role !== "admin")
    throw new GuildAuthError("guild_admin_required", 403);
}
export function getAdminMember(
  db: DatabaseSync,
  principal: GuildPrincipal,
  id: string,
) {
  admin(principal);
  return ownGuildProfile(db, id);
}
export function saveAdminMember(
  db: DatabaseSync,
  principal: GuildPrincipal,
  input: unknown,
  id?: string,
) {
  admin(principal);
  const values = memberInput.parse(input);
  return mutateGuild(db, () => {
    const previous = id ? ownGuildProfile(db, id) : null,
      target = id ?? guildId();
    if (
      target === principal.id &&
      (values.role !== "admin" || values.status !== "active")
    )
      throw new GuildAuthError("another_admin_required", 403);
    const actor = db
      .prepare("SELECT tavern_master FROM guild_members WHERE id=?")
      .get(principal.id);
    if (
      values.tavern_character !== undefined &&
      values.tavern_character !==
        String(
          (previous as Record<string, unknown> | null)?.tavern_character ?? "",
        ) &&
      !actor?.tavern_master
    )
      throw new GuildAuthError("tavern_master_required", 403);
    if (
      values.tavern_character &&
      db
        .prepare(
          "SELECT 1 FROM guild_members WHERE tavern_character=? AND id<>?",
        )
        .get(values.tavern_character, target)
    )
      throw new GuildAuthError("character_already_linked", 409);
    if (
      db
        .prepare("SELECT 1 FROM guild_members WHERE slug=? AND id<>?")
        .get(values.slug, target)
    )
      throw new GuildAuthError("slug_unavailable", 409);
    const email = values.email?.trim().toLowerCase();
    if (email && previous?.account_linked && email !== previous.email)
      throw new GuildAuthError("linked_email_immutable", 409);
    for (const [kind, value] of [
      ["phone", values.phone],
      ["email", email],
    ])
      if (
        value &&
        db
          .prepare(
            "SELECT 1 FROM guild_member_contacts WHERE kind=? AND normalized_value=? AND member_id<>?",
          )
          .get(kind!, value, target)
      )
        throw new GuildAuthError("contact_unavailable", 409);
    const entries = Object.entries(values)
      .filter(([key]) => !["phone", "email"].includes(key))
      .map(
        ([key, value]) =>
          [key, typeof value === "boolean" ? Number(value) : value] as [
            string,
            SQLInputValue,
          ],
      );
    if (previous)
      db.prepare(
        `UPDATE guild_members SET ${entries.map(([key]) => key + "=?").join(",")},updated_at=? WHERE id=?`,
      ).run(...entries.map(([, v]) => v), new Date().toISOString(), target);
    else
      db.prepare(
        `INSERT INTO guild_members(id,${entries.map(([key]) => key).join(",")}) VALUES(${entries.map(() => "?").join(",")},?)`,
      ).run(target, ...entries.map(([, v]) => v));
    for (const [kind, value] of [
      ["phone", values.phone],
      ["email", email],
    ]) {
      if (value === undefined) continue;
      const current = db
        .prepare(
          "SELECT id,normalized_value FROM guild_member_contacts WHERE member_id=? AND kind=? AND purpose=? ORDER BY id",
        )
        .all(target, kind!, "login-contact");
      if (current.length === 1 && current[0]!.normalized_value === value)
        continue;
      db.prepare(
        "DELETE FROM guild_member_contacts WHERE member_id=? AND kind=? AND purpose=?",
      ).run(target, kind!, "login-contact");
      if (value)
        db.prepare(
          "INSERT INTO guild_member_contacts(id,member_id,kind,normalized_value,purpose) VALUES(?,?,?,?,?)",
        ).run(guildId(), target, kind!, value, "login-contact");
    }
    if (values.status === "blocked")
      db.prepare(
        "UPDATE guild_sessions SET revoked_at=? WHERE member_id=? AND revoked_at IS NULL",
      ).run(new Date().toISOString(), target);
    auditGuild(
      db,
      principal,
      previous ? "member.updated" : "member.created",
      "member",
      target,
    );
    return ownGuildProfile(db, target);
  });
}
export const supportInput = z
  .object({
    member_id: z.string().min(1).max(128),
    start_date: z.iso.date(),
    end_date: z.iso
      .date()
      .nullable()
      .or(z.literal(""))
      .transform((value) => value || null),
    notes: z.string().max(600).default(""),
  })
  .strict()
  .refine(
    (value) => !value.end_date || value.end_date >= value.start_date,
    "invalid_period",
  );
export function saveSupportPeriod(
  db: DatabaseSync,
  principal: GuildPrincipal,
  input: unknown,
  id?: string,
) {
  admin(principal);
  const values = supportInput.parse(input);
  return mutateGuild(db, () => {
    if (
      !db
        .prepare("SELECT 1 FROM guild_members WHERE id=?")
        .get(values.member_id)
    )
      throw new GuildAuthError("member_not_found", 404);
    if (
      id &&
      !db.prepare("SELECT 1 FROM guild_support_periods WHERE id=?").get(id)
    )
      throw new GuildAuthError("period_not_found", 404);
    const target = id ?? guildId();
    if (id)
      db.prepare(
        "UPDATE guild_support_periods SET member_id=?,start_date=?,end_date=?,notes=?,updated_at=? WHERE id=?",
      ).run(
        values.member_id,
        values.start_date,
        values.end_date,
        values.notes,
        new Date().toISOString(),
        id,
      );
    else
      db.prepare(
        "INSERT INTO guild_support_periods(id,member_id,start_date,end_date,notes) VALUES(?,?,?,?,?)",
      ).run(
        target,
        values.member_id,
        values.start_date,
        values.end_date,
        values.notes,
      );
    auditGuild(
      db,
      principal,
      id ? "support.updated" : "support.created",
      "support",
      target,
    );
    return db
      .prepare("SELECT * FROM guild_support_periods WHERE id=?")
      .get(target)!;
  });
}
export function removeSupportPeriod(
  db: DatabaseSync,
  principal: GuildPrincipal,
  id: string,
) {
  admin(principal);
  return mutateGuild(db, () => {
    if (
      !db.prepare("DELETE FROM guild_support_periods WHERE id=?").run(id)
        .changes
    )
      throw new GuildAuthError("period_not_found", 404);
    auditGuild(db, principal, "support.deleted", "support", id);
  });
}
