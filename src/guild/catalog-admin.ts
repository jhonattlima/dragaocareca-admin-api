import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { z } from "zod";
import { GuildAuthError, type GuildPrincipal } from "./auth";
import { safeImage, auditGuild } from "./community";
import { guildId, mutateGuild } from "./transactions";
import { requireGuildUpload } from "./uploads";
import { publicFileUrl } from "./members";
const id = z.string().min(1).max(128);
export const achievementInput = z
  .object({
    name: z.string().trim().min(1).max(100),
    description: z.string().max(600).default(""),
    image_url: safeImage.default(""),
    badge_image_url: safeImage.default(""),
    image_file_id: id.nullable().optional(),
    category: z.string().max(80).optional(),
    rarity: z.enum(["Comum", "Incomum", "Raro", "Épico", "Lendário"]),
    active: z.boolean(),
    scope: z.enum(["guild", "game"]).optional(),
    game_key: z.string().min(1).max(64).nullable().optional(),
  })
  .strict();
export const filmInput = z
  .object({
    title: z.string().trim().min(1).max(150),
    slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,99}$/),
    year: z.number().int().min(1888).max(2200),
    synopsis: z.string().max(2000).default(""),
    poster_url: safeImage.default(""),
    poster_file_id: id.nullable().optional(),
    runtime: z.number().int().min(0).max(600).default(0),
    tmdb_id: z.number().int().min(0).default(0),
  })
  .strict();
export const sessionInput = z
  .object({
    film_id: id,
    selected_by: id
      .or(z.literal(""))
      .nullable()
      .transform((value) => value || null),
    pitch: z.string().max(800).default(""),
    status: z.enum(["proximo", "em_andamento", "encerrado"]),
    watch_deadline: z.iso.date().nullable().optional(),
    discussion_date: z.iso.date().nullable().optional(),
  })
  .strict();
export const awardInput = z
  .object({
    member_id: id,
    achievement_id: id,
    awarded_at: z.iso.date(),
    awarded_by: id.optional(),
    notes: z.string().max(600).default(""),
  })
  .strict();
function admin(principal: GuildPrincipal) {
  if (principal.role !== "admin")
    throw new GuildAuthError("guild_admin_required", 403);
}
// Internal static-table persistence only. Route input is always parsed by its explicit domain schema.
function saveRow(
  db: DatabaseSync,
  table: "guild_achievements" | "guild_films" | "guild_film_sessions",
  values: Record<string, SQLInputValue>,
  target: string,
  exists: boolean,
) {
  const fields = Object.keys(values),
    args = Object.values(values);
  if (exists)
    db.prepare(
      `UPDATE ${table} SET ${fields.map((key) => key + "=?").join(",")},updated_at=? WHERE id=?`,
    ).run(...args, new Date().toISOString(), target);
  else
    db.prepare(
      `INSERT INTO ${table}(id,${fields.join(",")}) VALUES(?,${fields.map(() => "?").join(",")})`,
    ).run(target, ...args);
  return db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(target)!;
}
function previous(db: DatabaseSync, table: string, id?: string) {
  if (!id) return null;
  const row = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id);
  if (!row) throw new GuildAuthError("resource_not_found", 404);
  return row;
}
export function saveAchievement(
  db: DatabaseSync,
  principal: GuildPrincipal,
  input: unknown,
  id?: string,
) {
  admin(principal);
  const value = achievementInput.parse(input);
  return mutateGuild(db, () => {
    const old = previous(db, "guild_achievements", id),
      target = id ?? guildId(),
      scope = value.scope ?? String(old?.scope ?? "guild"),
      gameKey =
        value.game_key === undefined ? (old?.game_key ?? null) : value.game_key;
    if ((scope === "guild" && gameKey) || (scope === "game" && !gameKey))
      throw new GuildAuthError("invalid_achievement_scope", 400);
    if (value.image_file_id && value.image_file_id !== old?.image_file_id)
      requireGuildUpload(db, value.image_file_id, principal.id, "achievement");
    const row = saveRow(
      db,
      "guild_achievements",
      {
        ...value,
        active: Number(value.active),
        scope,
        game_key: scope === "guild" ? null : gameKey,
        ...(value.image_file_id === undefined
          ? {}
          : { image_file_id: value.image_file_id }),
      } as Record<string, SQLInputValue>,
      target,
      Boolean(old),
    );
    auditGuild(
      db,
      principal,
      old ? "achievement.updated" : "achievement.created",
      "achievement",
      target,
    );
    return {
      ...row,
      active: Boolean(row.active),
      image_url: publicFileUrl(row.image_file_id, row.image_url),
    };
  });
}
export function saveFilm(
  db: DatabaseSync,
  principal: GuildPrincipal,
  input: unknown,
  id?: string,
) {
  admin(principal);
  const value = filmInput.parse(input);
  return mutateGuild(db, () => {
    const old = previous(db, "guild_films", id),
      target = id ?? guildId();
    if (
      db
        .prepare("SELECT 1 FROM guild_films WHERE slug=? AND id<>?")
        .get(value.slug, target)
    )
      throw new GuildAuthError("slug_unavailable", 409);
    if (value.poster_file_id && value.poster_file_id !== old?.poster_file_id)
      requireGuildUpload(db, value.poster_file_id, principal.id, "film");
    const row = saveRow(db, "guild_films", value, target, Boolean(old));
    auditGuild(
      db,
      principal,
      old ? "film.updated" : "film.created",
      "film",
      target,
    );
    return {
      ...row,
      poster_url: publicFileUrl(row.poster_file_id, row.poster_url),
    };
  });
}
export function saveFilmSession(
  db: DatabaseSync,
  principal: GuildPrincipal,
  input: unknown,
  id?: string,
) {
  admin(principal);
  const value = sessionInput.parse(input);
  return mutateGuild(db, () => {
    const old = previous(db, "guild_film_sessions", id),
      target = id ?? guildId();
    if (!db.prepare("SELECT 1 FROM guild_films WHERE id=?").get(value.film_id))
      throw new GuildAuthError("film_not_found", 404);
    if (
      value.selected_by &&
      !db
        .prepare("SELECT 1 FROM guild_members WHERE id=? AND status='active'")
        .get(value.selected_by)
    )
      throw new GuildAuthError("member_not_found", 404);
    if (
      db
        .prepare("SELECT 1 FROM guild_film_sessions WHERE film_id=? AND id<>?")
        .get(value.film_id, target)
    )
      throw new GuildAuthError("session_already_exists", 409);
    const row = saveRow(db, "guild_film_sessions", value, target, Boolean(old));
    auditGuild(
      db,
      principal,
      old ? "film-session.updated" : "film-session.created",
      "film-session",
      target,
    );
    return row;
  });
}
export function awardAchievement(
  db: DatabaseSync,
  principal: GuildPrincipal,
  input: unknown,
) {
  admin(principal);
  const value = awardInput.parse(input);
  if (value.awarded_by && value.awarded_by !== principal.id)
    throw new GuildAuthError("award_actor_immutable", 403);
  return mutateGuild(db, () => {
    if (
      !db
        .prepare("SELECT 1 FROM guild_members WHERE id=?")
        .get(value.member_id) ||
      !db
        .prepare("SELECT 1 FROM guild_achievements WHERE id=?")
        .get(value.achievement_id)
    )
      throw new GuildAuthError("resource_not_found", 404);
    if (
      db
        .prepare(
          "SELECT 1 FROM guild_member_achievements WHERE member_id=? AND achievement_id=?",
        )
        .get(value.member_id, value.achievement_id)
    )
      throw new GuildAuthError("achievement_already_awarded", 409);
    const target = guildId();
    db.prepare(
      "INSERT INTO guild_member_achievements(id,member_id,achievement_id,awarded_at,awarded_by,notes,source_domain) VALUES(?,?,?,?,?,?,'administrative')",
    ).run(
      target,
      value.member_id,
      value.achievement_id,
      value.awarded_at,
      principal.id,
      value.notes,
    );
    auditGuild(
      db,
      principal,
      "achievement.awarded",
      "member-achievement",
      target,
    );
    return db
      .prepare("SELECT * FROM guild_member_achievements WHERE id=?")
      .get(target)!;
  });
}
export function removeAchievementAward(
  db: DatabaseSync,
  principal: GuildPrincipal,
  id: string,
) {
  admin(principal);
  return mutateGuild(db, () => {
    if (
      !db.prepare("DELETE FROM guild_member_achievements WHERE id=?").run(id)
        .changes
    )
      throw new GuildAuthError("award_not_found", 404);
    auditGuild(db, principal, "achievement.revoked", "member-achievement", id);
  });
}
