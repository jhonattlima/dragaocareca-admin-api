import { guildId, mutateGuild } from "./transactions";
import { requireGuildUpload } from "./uploads";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { z } from "zod";
import { GuildAuthError, ownGuildProfile, type GuildPrincipal } from "./auth";
import { publicFileUrl } from "./members";

export const safeImage = z
  .string()
  .max(2048)
  .refine((value) => {
    if (!value) return true;
    if (/[\\\u0000-\u001f\u007f]/.test(value)) return false;
    if (value.startsWith("/") && !value.startsWith("//")) return true;
    try {
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password;
    } catch {
      return false;
    }
  }, "invalid_image_url");
const ability = z
  .object({
    kind: z.enum(["especie", "classe", "especial"]),
    name: z.string().trim().min(1).max(40),
    effect: z.string().trim().max(480).default(""),
    focus: z.enum(["", "fisico", "mental"]).default(""),
    limit: z.string().trim().max(160).default(""),
  })
  .strict();
const abilities = z
  .array(ability)
  .max(3)
  .refine(
    (items) =>
      new Set(items.map((i) => i.kind)).size === items.length &&
      items.every((i) => i.kind !== "especial" || i.limit.length > 0),
    "invalid_abilities",
  )
  .transform((items) =>
    items
      .map((i) => ({ ...i, limit: i.kind === "especial" ? i.limit : "" }))
      .sort(
        (a, b) =>
          ["especie", "classe", "especial"].indexOf(a.kind) -
          ["especie", "classe", "especial"].indexOf(b.kind),
      ),
  );
export const profilePatch = z
  .object({
    display_name: z.string().trim().min(1).max(80).optional(),
    character_name: z.string().trim().max(80).optional(),
    bio: z.string().trim().max(600).optional(),
    species: z.string().trim().max(40).optional(),
    class_name: z.string().trim().max(40).optional(),
    alignment: z
      .enum([
        "",
        "leal-bom",
        "neutro-bom",
        "caotico-bom",
        "leal-neutro",
        "neutro",
        "caotico-neutro",
        "leal-mau",
        "neutro-mau",
        "caotico-mau",
      ])
      .optional(),
    emblem: z
      .enum([
        "",
        "arcano",
        "guardiao",
        "trovador",
        "silvestre",
        "sombra",
        "engenho",
      ])
      .optional(),
    attribute: z.number().int().min(2).max(5).optional(),
    abilities: abilities.optional(),
    avatar_url: safeImage.optional(),
    avatar_file_id: z.string().max(128).nullable().optional(),
  })
  .strict();
export function auditGuild(
  db: DatabaseSync,
  actor: GuildPrincipal,
  action: string,
  type: string,
  id: string,
  options: { domain?: string; details?: Record<string, unknown> } = {},
) {
  db.prepare(
    "INSERT INTO guild_audit_log(id,actor_id,action,target_type,target_id,details,domain) VALUES(?,?,?,?,?,?,?)",
  ).run(
    guildId(),
    actor.id,
    action,
    type,
    id,
    JSON.stringify(options.details ?? {}),
    options.domain ?? "community",
  );
}
export function patchOwnGuildProfile(
  db: DatabaseSync,
  principal: GuildPrincipal,
  input: unknown,
) {
  const patch = profilePatch.parse(input);
  return mutateGuild(db, () => {
    const previous: Record<string, unknown> = ownGuildProfile(db, principal.id);
    if (previous.status !== "active")
      throw new GuildAuthError("member_unavailable", 403);
    if (
      previous.sheet_sealed &&
      principal.role !== "admin" &&
      ((patch.attribute !== undefined &&
        patch.attribute !== previous.attribute) ||
        (patch.abilities !== undefined &&
          JSON.stringify(patch.abilities) !==
            JSON.stringify(previous.abilities)))
    )
      throw new GuildAuthError("sheet_sealed", 403);
    if (
      patch.avatar_file_id &&
      patch.avatar_file_id !== previous.avatar_file_id
    )
      requireGuildUpload(db, patch.avatar_file_id, principal.id, "avatar");
    const entries = Object.entries(patch).map(
      ([key, value]) =>
        [key, key === "abilities" ? JSON.stringify(value) : value] as [
          string,
          SQLInputValue,
        ],
    );
    if (entries.length)
      db.prepare(
        `UPDATE guild_members SET ${entries.map(([key]) => key + "=?").join(",")},updated_at=? WHERE id=?`,
      ).run(
        ...entries.map(([, value]) => value),
        new Date().toISOString(),
        principal.id,
      );
    auditGuild(db, principal, "profile.updated", "member", principal.id);
    return ownGuildProfile(db, principal.id);
  });
}
export function addOwnContactEmail(
  db: DatabaseSync,
  principal: GuildPrincipal,
  input: unknown,
) {
  const { email } = z
    .object({
      email: z
        .email()
        .max(254)
        .transform((value) => value.trim().toLowerCase()),
    })
    .strict()
    .parse(input);
  return mutateGuild(db, () => {
    const previous: Record<string, unknown> = ownGuildProfile(db, principal.id);
    if (previous.account_linked || previous.email || previous.contact_email)
      throw new GuildAuthError("contact_already_defined", 409);
    if (
      db
        .prepare(
          "SELECT 1 FROM guild_member_contacts WHERE kind='email' AND normalized_value=?",
        )
        .get(email)
    )
      throw new GuildAuthError("contact_unavailable", 409);
    // User input is a contact address only, never evidence for binding an OAuth identity.
    db.prepare(
      "INSERT INTO guild_member_contacts(id,member_id,kind,normalized_value,purpose) VALUES(?,?,'email',?,'contact')",
    ).run(guildId(), principal.id, email);
    auditGuild(db, principal, "contact.added", "member", principal.id);
    return { ok: true };
  });
}
const game = z
  .object({
    id: z.string().trim().min(1).max(80),
    name: z.string().trim().min(1).max(120),
    platforms: z
      .array(
        z.enum(["PC", "PlayStation", "Xbox", "Nintendo", "Mobile", "Outros"]),
      )
      .max(6)
      .default(["Outros"]),
    year: z.number().int().min(1900).max(2200).nullable().optional(),
    image: safeImage.nullable().optional(),
    rating: z.number().finite().nullable().optional(),
    metacritic: z.number().finite().nullable().optional(),
    genres: z.array(z.string().max(80)).max(6).optional(),
    description: z.string().max(400).optional(),
    source: z
      .enum([
        "rawg",
        "steam",
        "catalog",
        "igdb",
        "giantbomb",
        "gamebrain",
        "custom",
      ])
      .default("catalog"),
    steamId: z.number().int().optional(),
    rawgId: z.number().int().optional(),
    igdbId: z.number().int().optional(),
    giantbombId: z.number().int().optional(),
    gamebrainId: z.number().int().optional(),
  })
  .strict();
export const top5Input = z
  .object({
    name: z.string().trim().min(2).max(42),
    games: z
      .array(game)
      .length(5)
      .refine(
        (items) => new Set(items.map((i) => i.name.toLowerCase())).size === 5,
        "duplicate_games",
      ),
    photo_url: safeImage.optional(),
    photo_file_id: z.string().max(128).nullable().optional(),
  })
  .strict();
export function top5Dto(
  row: Record<string, unknown>,
): Record<string, unknown> & { games: unknown; photo_url: string | null } {
  return {
    ...row,
    games: typeof row.games === "string" ? JSON.parse(row.games) : row.games,
    photo_url: publicFileUrl(row.photo_file_id, row.photo_url),
  };
}
export function getGuildTop5(db: DatabaseSync, key: string) {
  const row = db
    .prepare(
      "SELECT e.* FROM guild_top5_entries e WHERE e.id=? OR e.legacy_id=? ORDER BY e.id LIMIT 1",
    )
    .get(key, key);
  if (!row) throw new GuildAuthError("entry_not_found", 404);
  return top5Dto(row);
}
export function saveGuildTop5(
  db: DatabaseSync,
  principal: GuildPrincipal,
  input: unknown,
  key?: string,
) {
  const patch = top5Input.parse(input);
  return mutateGuild(db, () => {
    const previous = key ? getGuildTop5(db, key) : null;
    if (previous && principal.role !== "admin")
      throw new GuildAuthError("entry_not_owned", 403);
    if (patch.photo_file_id && patch.photo_file_id !== previous?.photo_file_id)
      requireGuildUpload(db, patch.photo_file_id, principal.id, "top5");
    const id = previous ? String(previous.id) : guildId();
    if (previous)
      db.prepare(
        "UPDATE guild_top5_entries SET name=?,games=?,photo_url=?,photo_file_id=?,updated_at=? WHERE id=?",
      ).run(
        patch.name,
        JSON.stringify(patch.games),
        patch.photo_url ?? String(previous.photo_url ?? ""),
        patch.photo_file_id === undefined
          ? (previous.photo_file_id as SQLInputValue)
          : patch.photo_file_id,
        new Date().toISOString(),
        id,
      );
    else
      db.prepare(
        "INSERT INTO guild_top5_entries(id,member_id,name,games,photo_url,photo_file_id) VALUES(?,?,?,?,?,?)",
      ).run(
        id,
        principal.id,
        patch.name,
        JSON.stringify(patch.games),
        patch.photo_url ?? "",
        patch.photo_file_id ?? null,
      );
    auditGuild(
      db,
      principal,
      previous ? "top5.updated" : "top5.created",
      "top5",
      id,
    );
    return getGuildTop5(db, id);
  });
}
export function removeGuildTop5(
  db: DatabaseSync,
  principal: GuildPrincipal,
  key: string,
) {
  return mutateGuild(db, () => {
    const row = getGuildTop5(db, key);
    if (principal.role !== "admin")
      throw new GuildAuthError("entry_not_owned", 403);
    db.prepare("DELETE FROM guild_top5_entries WHERE id=?").run(String(row.id));
    auditGuild(db, principal, "top5.deleted", "top5", String(row.id));
  });
}

const memberFields = [
  "id",
  "created_at",
  "status",
  "display_name",
  "slug",
  "character_name",
  "bio",
  "role",
  "species",
  "class_name",
  "alignment",
  "attribute",
  "emblem",
  "abilities",
  "level",
  "sheet_sealed",
  "xp",
  "is_host",
  "portrait_default",
  "support_months",
  "avatar_url",
] as const;
export function memberSheet(db: DatabaseSync, key: string) {
  const row = db
    .prepare(
      "SELECT id FROM guild_members WHERE (id=? OR slug=?) AND status='active' AND role IN ('guilder','teleouvinte','admin') ORDER BY id LIMIT 1",
    )
    .get(key, key);
  if (!row) throw new GuildAuthError("member_not_found", 404);
  const profile: Record<string, unknown> = ownGuildProfile(db, String(row.id));
  return Object.fromEntries(memberFields.map((key) => [key, profile[key]]));
}
export function listMemberSheets(
  db: DatabaseSync,
  limit: number,
  offset: number,
  search = "",
) {
  const filter =
    "status='active' AND role IN ('guilder','teleouvinte','admin') AND (instr(lower(display_name),lower(?))>0 OR instr(lower(COALESCE(character_name,'')),lower(?))>0)";
  const rows = db
    .prepare(
      "SELECT id FROM guild_members WHERE " +
        filter +
        " ORDER BY display_name,id LIMIT ? OFFSET ?",
    )
    .all(search, search, limit, offset);
  return {
    items: rows.map((row) => memberSheet(db, String(row.id))),
    totalItems: Number(
      db
        .prepare("SELECT count(*) n FROM guild_members WHERE " + filter)
        .get(search, search)!.n,
    ),
    limit,
    offset,
  };
}
