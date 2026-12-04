import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { GuildAuthError, type GuildPrincipal } from "./auth";
import { supportMonths } from "./members";
import calendar = require("./ranking-period.cjs");
export const rankingQuery = z
  .object({
    key: z.enum(["xp", "feitos", "apoio"]).default("xp"),
    mode: z.enum(["all", "week", "month", "year", "custom"]).default("week"),
    start: z.iso.date().optional(),
    end: z.iso.date().optional(),
  })
  .strict();
export function guildRankings(
  db: DatabaseSync,
  p: GuildPrincipal,
  input: unknown,
  now = Date.now(),
) {
  if (p.status !== "active" || p.role === "pending")
    throw new GuildAuthError("membership_pending", 403);
  const query = rankingQuery.parse(input);
  let period: ReturnType<typeof calendar.period>;
  try {
    period = calendar.period(
      query.key === "xp" ? query.mode : "all",
      query.start,
      query.end,
      now,
    );
  } catch {
    throw new GuildAuthError("invalid_ranking_period", 400);
  }
  const scores: Record<string, number> = {},
    members = db
      .prepare(
        "SELECT id,is_host,support_months_prior FROM guild_members WHERE status='active' AND role!='pending'",
      )
      .all(),
    eligible = new Set(
      members
        .filter((m) => query.key === "feitos" || !m.is_host)
        .map((m) => String(m.id)),
    );
  if (query.key === "xp") {
    const rows = db
      .prepare(
        "SELECT l.member_id,SUM(l.delta_xp) AS score FROM guild_xp_ledger l WHERE l.reversal_of IS NULL AND NOT EXISTS(SELECT 1 FROM guild_xp_ledger r WHERE r.reversal_of=l.id) AND julianday(l.created_at)>=julianday(?) AND julianday(l.created_at)<julianday(?) GROUP BY l.member_id",
      )
      .all(period.from, period.until);
    for (const row of rows)
      if (eligible.has(String(row.member_id)))
        scores[String(row.member_id)] = Number(row.score);
  } else if (query.key === "feitos") {
    for (const row of db
      .prepare(
        "SELECT a.member_id,count(*) AS score FROM guild_member_achievements a JOIN guild_achievements d ON d.id=a.achievement_id WHERE d.active=1 GROUP BY a.member_id",
      )
      .all())
      if (eligible.has(String(row.member_id)))
        scores[String(row.member_id)] = Number(row.score);
  } else
    for (const row of members)
      if (eligible.has(String(row.id)))
        scores[String(row.id)] =
          Number(row.support_months_prior) +
          supportMonths(
            db
              .prepare(
                "SELECT start_date,end_date FROM guild_support_periods WHERE member_id=?",
              )
              .all(row.id)
              .map((r) => ({
                start_date: String(r.start_date),
                end_date: r.end_date ? String(r.end_date) : null,
              })),
            calendar.day(now),
          );
  return { key: query.key, period, scores };
}
