import { createHash } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { z } from "zod";
import { guildMemberToolsReady } from "../database/migrations/guild-member-tools";
import { GuildAuthError, type GuildPrincipal } from "./auth";
import { auditGuild } from "./community";
import { mutateGuild } from "./transactions";
import { reconcileGuildXpMilestones } from "./xp-achievements";

type Row = Record<string, SQLInputValue>;
export const memberMergeInput = z
  .object({
    source_id: z.string().regex(/^[a-z0-9]{15}$/),
    target_id: z.string().regex(/^[a-z0-9]{15}$/),
    revision: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict();
const securityTables = new Set([
  "guild_sessions",
  "guild_oauth_flows",
  "guild_login_challenges",
  "guild_tavern_access",
]);
const historicalTables = new Set(["guild_audit_log", "guild_member_merges"]);
const quoted = (name: string) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(name))
    throw Error("Invalid Guild schema identifier");
  return '"' + name + '"';
};

function memberReferences(db: DatabaseSync) {
  return db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name GLOB 'guild_*' ORDER BY name",
    )
    .all()
    .flatMap((table) => {
      const name = String(table.name);
      const columns = db
        .prepare("PRAGMA foreign_key_list(" + quoted(name) + ")")
        .all()
        .filter((fk) => fk.table === "guild_members")
        .map((fk) => String(fk.from));
      return columns.length ? [{ name, columns }] : [];
    });
}

function inspect(db: DatabaseSync, principal: GuildPrincipal, input: unknown) {
  if (principal.role !== "admin" || principal.status !== "active")
    throw new GuildAuthError("guild_admin_required", 403);
  if (!guildMemberToolsReady(db))
    throw new GuildAuthError("member_tools_not_provisioned", 503);
  const value = memberMergeInput.parse(input);
  if (value.source_id === value.target_id || value.source_id === principal.id)
    throw new GuildAuthError("invalid_member_merge", 409);
  const source = db
    .prepare("SELECT * FROM guild_members WHERE id=?")
    .get(value.source_id);
  const target = db
    .prepare("SELECT * FROM guild_members WHERE id=?")
    .get(value.target_id);
  if (!source || !target) throw new GuildAuthError("member_not_found", 404);
  const previous = db
    .prepare("SELECT target_id FROM guild_member_merges WHERE source_id=?")
    .get(value.source_id);
  if (previous && previous.target_id !== value.target_id)
    throw new GuildAuthError("member_already_merged", 409);
  if (
    target.status !== "active" ||
    target.role === "pending" ||
    db
      .prepare("SELECT 1 FROM guild_member_merges WHERE source_id=?")
      .get(value.target_id)
  ) {
    throw new GuildAuthError("merge_target_unavailable", 409);
  }
  if (!previous && source.status !== "active")
    throw new GuildAuthError("merge_source_unavailable", 409);
  if (source.role === "admin" && target.role !== "admin")
    throw new GuildAuthError("merge_admin_conflict", 409);
  if (
    Date.parse(String(source.created_at)) <
    Date.parse(String(target.created_at))
  ) {
    throw new GuildAuthError("keep_oldest_member", 409);
  }
  const references = memberReferences(db);
  const history = references.map(({ name, columns }) => {
    const where = columns.map((column) => quoted(column) + "=?").join(" OR ");
    return {
      table: name,
      columns,
      rows: db
        .prepare(
          "SELECT * FROM " +
            quoted(name) +
            " WHERE " +
            where +
            " ORDER BY rowid",
        )
        .all(...columns.map(() => value.source_id)),
    };
  });
  const revision = createHash("sha256")
    .update(JSON.stringify({ source, target, history }))
    .digest("hex");
  return {
    value,
    source,
    target,
    history,
    revision,
    already: Boolean(previous),
  };
}

export function previewGuildMemberMerge(
  db: DatabaseSync,
  principal: GuildPrincipal,
  input: unknown,
) {
  const result = inspect(db, principal, input);
  const display = (row: Row) => ({
    id: String(row.id),
    display_name: String(row.display_name),
    character_name: row.character_name,
    created_at: row.created_at,
    role: row.role,
    xp: Number(row.xp),
  });
  return {
    source: display(result.source),
    target: display(result.target),
    revision: result.revision,
    already: result.already,
    records: result.history
      .filter((entry) => entry.rows.length)
      .map((entry) => ({ table: entry.table, count: entry.rows.length })),
  };
}

/** The original profile is authoritative. Conflicting source rows remain on its retired account. */
export function mergeGuildMembers(
  db: DatabaseSync,
  principal: GuildPrincipal,
  input: unknown,
) {
  return mutateGuild(db, () => {
    const result = inspect(db, principal, input);
    if (result.already)
      return { target_id: result.value.target_id, already: true };
    if (!result.value.revision || result.value.revision !== result.revision)
      throw new GuildAuthError("merge_preview_changed", 409);
    const { source_id: source, target_id: target } = result.value;
    const at = new Date().toISOString();
    const summary: {
      moved: Record<string, number>;
      preserved: Record<string, number>;
    } = { moved: {}, preserved: {} };

    // An XP event and its reversal move together, and the same event can never pay twice.
    let transferredXp = 0;
    const originals = db
      .prepare(
        "SELECT * FROM guild_xp_ledger WHERE member_id=? AND reversal_of IS NULL ORDER BY created_at,id",
      )
      .all(source);
    for (const row of originals) {
      const reversal = db
        .prepare("SELECT * FROM guild_xp_ledger WHERE reversal_of=?")
        .get(String(row.id));
      if (
        db
          .prepare(
            "SELECT 1 FROM guild_xp_ledger WHERE member_id=? AND event_key=?",
          )
          .get(target, row.event_key!)
      ) {
        summary.preserved.guild_xp_ledger =
          (summary.preserved.guild_xp_ledger ?? 0) +
          1 +
          Number(Boolean(reversal));
        continue;
      }
      db.prepare("UPDATE guild_xp_ledger SET member_id=? WHERE id=?").run(
        target,
        row.id!,
      );
      transferredXp += Number(row.delta_xp);
      summary.moved.guild_xp_ledger = (summary.moved.guild_xp_ledger ?? 0) + 1;
      if (reversal) {
        db.prepare("UPDATE guild_xp_ledger SET member_id=? WHERE id=?").run(
          target,
          reversal.id!,
        );
        transferredXp += Number(reversal.delta_xp);
        summary.moved.guild_xp_ledger++;
      }
    }
    if (Number(result.target.xp) + transferredXp < 0)
      throw new GuildAuthError("xp_balance_conflict", 409);

    for (const { table, columns, rows } of result.history) {
      if (
        securityTables.has(table) ||
        historicalTables.has(table) ||
        table === "guild_xp_ledger"
      )
        continue;
      const update = db.prepare(
        "UPDATE " +
          quoted(table) +
          " SET " +
          columns
            .map(
              (column) =>
                quoted(column) +
                "=CASE WHEN " +
                quoted(column) +
                "=? THEN ? ELSE " +
                quoted(column) +
                " END",
            )
            .join(",") +
          " WHERE id=?",
      );
      for (const row of rows) {
        try {
          update.run(...columns.flatMap(() => [source, target]), row.id!);
          summary.moved[table] = (summary.moved[table] ?? 0) + 1;
        } catch (error) {
          if (
            !(error instanceof Error) ||
            !error.message.startsWith("UNIQUE constraint failed:")
          )
            throw error;
          summary.preserved[table] = (summary.preserved[table] ?? 0) + 1;
        }
      }
    }
    db.prepare("UPDATE guild_xp_ledger SET actor_id=? WHERE actor_id=?").run(
      target,
      source,
    );
    db.prepare(
      "UPDATE guild_event_scrolls SET first_profile=? WHERE first_profile=?",
    ).run(target, source);
    for (const award of db
      .prepare("SELECT year,winner_ids FROM guild_xp_year_awards")
      .all()) {
      const winners = JSON.parse(String(award.winner_ids)) as string[];
      if (winners.includes(source)) {
        db.prepare(
          "UPDATE guild_xp_year_awards SET winner_ids=? WHERE year=?",
        ).run(
          JSON.stringify([
            ...new Set(winners.map((id) => (id === source ? target : id))),
          ]),
          award.year!,
        );
      }
    }
    db.prepare(
      "UPDATE guild_sessions SET revoked_at=? WHERE member_id=? AND revoked_at IS NULL",
    ).run(at, source);
    db.prepare(
      "UPDATE guild_tavern_access SET used_at=CASE WHEN kind='ticket' THEN ? ELSE NULL END,expires_at=? WHERE member_id=?",
    ).run(at, at, source);
    db.prepare(
      "UPDATE guild_oauth_flows SET claimed_at=?,expires_at=? WHERE link_member_id=? AND claimed_at IS NULL",
    ).run(at, at, source);
    db.prepare(
      "UPDATE guild_login_challenges SET consumed_at=? WHERE member_id=? AND consumed_at IS NULL",
    ).run(at, source);
    db.prepare(
      "UPDATE guild_members SET xp=xp+?,xp_updated_at=? WHERE id=?",
    ).run(transferredXp, at, target);
    db.prepare(
      "UPDATE guild_members SET status='blocked',tavern_character=NULL,updated_at=? WHERE id=?",
    ).run(at, source);
    db.prepare(
      "UPDATE guild_member_merges SET target_id=? WHERE target_id=?",
    ).run(target, source);
    db.prepare(
      "INSERT INTO guild_member_merges(source_id,target_id,actor_id,created_at,source_snapshot,summary) VALUES(?,?,?,?,?,?)",
    ).run(
      source,
      target,
      principal.id,
      at,
      JSON.stringify(result.source),
      JSON.stringify(summary),
    );
    auditGuild(db, principal, "member.merged", "member", target, {
      details: { source_id: source, ...summary },
    });
    reconcileGuildXpMilestones(db, target);
    return { target_id: target, already: false, ...summary };
  });
}
