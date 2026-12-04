import { GuildAuthError } from "./auth";
import { guildId } from "./transactions";
import { birthdayClock } from "./birthdays";
import { reconcileGuildXpMilestones } from "./xp-achievements";
import type { DatabaseSync } from "node:sqlite";

/** Operational ledger projection remains protected by podcast-admin JWT. */
export function listGuildXpLedger(
  db: DatabaseSync,
  limit: number,
  offset: number,
) {
  return db
    .prepare(
      `SELECT id,member_id,event_key,source_domain,source_type,source_id,
    delta_xp,reversal_of,created_at FROM guild_xp_ledger ORDER BY created_at DESC,id LIMIT ? OFFSET ?`,
    )
    .all(limit, offset);
}

/** Derived badges are reconciled only within a validated domain write, never during import/startup. */
export function reconcileGuildJourney(db: DatabaseSync, memberId: string) {
  const member = db
    .prepare("SELECT status,role FROM guild_members WHERE id=?")
    .get(memberId);
  if (!member || member.status !== "active" || member.role === "pending")
    return;
  const grant = (
    achievement: string,
    at: unknown,
    domain: string,
    eventKey: string,
  ) => {
    if (
      !db
        .prepare("SELECT 1 FROM guild_achievements WHERE id=? AND active=1")
        .get(achievement)
    )
      return;
    const instant = new Date(String(at));
    const day = Number.isFinite(+instant)
      ? birthdayClock(instant).day
      : birthdayClock().day;
    db.prepare(
      "INSERT INTO guild_member_achievements(id,member_id,achievement_id,awarded_at,notes,source_domain,source_event_key) VALUES(?,?,?,?,'Concedido automaticamente a partir do histórico da Guilda.',?,?) ON CONFLICT(member_id,achievement_id) DO NOTHING",
    ).run(guildId(), memberId, achievement, day, domain, eventKey);
  };
  const logs = db
    .prepare(
      "SELECT l.event_key,l.created_at,l.source_domain FROM guild_xp_ledger l WHERE l.member_id=? AND l.reversal_of IS NULL AND NOT EXISTS(SELECT 1 FROM guild_xp_ledger r WHERE r.reversal_of=l.id) AND (l.score>0 OR l.delta_xp>0) ORDER BY l.created_at,l.id",
    )
    .all(memberId);
  const first = logs.find((log) =>
    /^(manual:|(?:fruta|sangue|filmao|palavra|desafio|trivia|quem-disse)@|ficha$|top5$|campanhas$)/.test(
      String(log.event_key),
    ),
  );
  if (first)
    grant(
      "questfirst00001",
      first.created_at,
      String(first.source_domain),
      String(first.event_key),
    );
  const review = db
    .prepare(
      "SELECT id,created_at FROM guild_film_reviews WHERE member_id=? ORDER BY created_at,id LIMIT 1",
    )
    .get(memberId);
  if (review)
    grant(
      "filmcritic00001",
      review.created_at,
      "community",
      "review:" + String(review.id),
    );
  const found = db
      .prepare(
        "SELECT d.id,d.created_at,e.scroll FROM guild_scroll_discoveries d JOIN guild_event_scrolls e ON e.id=d.item WHERE d.member_id=? ORDER BY d.created_at,d.id",
      )
      .all(memberId),
    seen = new Set<string>();
  for (const row of found) {
    if (seen.has(String(row.scroll))) continue;
    seen.add(String(row.scroll));
    if (seen.size === 5) {
      grant(
        "scrollfive00001",
        row.created_at,
        "event",
        "discovery:" + String(row.id),
      );
      break;
    }
  }
}

export type GuildXpDomain =
  "game" | "mission" | "community" | "event" | "administrative" | "legacy";
/** Caller owns the synchronous transaction containing the validated source record. */
export function creditGuildXp(
  db: DatabaseSync,
  input: {
    memberId: string;
    eventKey: string;
    xp: number;
    score: number;
    total: number;
    domain: GuildXpDomain;
    type: string;
    sourceId: string;
    filmReward?: boolean;
    answers?: unknown;
  },
) {
  if (
    !Number.isSafeInteger(input.xp) ||
    input.xp < 0 ||
    !Number.isFinite(input.score) ||
    !Number.isFinite(input.total)
  )
    throw new Error("Invalid server XP grant");
  const id = guildId(),
    insert = db
      .prepare(
        "INSERT INTO guild_xp_ledger(id,member_id,event_key,delta_xp,score,total,answers,film_reward,source_domain,source_type,source_id) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(member_id,event_key) DO NOTHING",
      )
      .run(
        id,
        input.memberId,
        input.eventKey,
        input.xp,
        input.score,
        input.total,
        JSON.stringify(input.answers ?? []),
        Number(input.filmReward ?? false),
        input.domain,
        input.type,
        input.sourceId,
      );
  if (insert.changes)
    db.prepare(
      "UPDATE guild_members SET xp=xp+?,xp_updated_at=? WHERE id=?",
    ).run(input.xp, new Date().toISOString(), input.memberId);
  reconcileGuildXpMilestones(db, input.memberId);
  return {
    inserted: Boolean(insert.changes),
    grant: db
      .prepare(
        "SELECT * FROM guild_xp_ledger WHERE member_id=? AND event_key=?",
      )
      .get(input.memberId, input.eventKey)!,
  };
}
/** Full append-only reversal: never mutate the original grant or subtract twice. */
export function reverseGuildXp(
  db: DatabaseSync,
  grantId: string,
  actorId: string,
  reason: string,
) {
  const grant = db
    .prepare("SELECT * FROM guild_xp_ledger WHERE id=?")
    .get(grantId);
  if (!grant || grant.reversal_of || Number(grant.delta_xp) < 0)
    throw new GuildAuthError("invalid_xp_grant", 409);
  const previous = db
    .prepare("SELECT id FROM guild_xp_ledger WHERE reversal_of=?")
    .get(grantId);
  if (previous) return { already: true, id: String(previous.id) };
  const member = db
      .prepare("SELECT xp FROM guild_members WHERE id=?")
      .get(String(grant.member_id)),
    amount = Number(grant.delta_xp);
  if (!member || Number(member.xp) < amount)
    throw new GuildAuthError("xp_balance_conflict", 409);
  const id = guildId();
  db.prepare(
    "INSERT INTO guild_xp_ledger(id,member_id,event_key,delta_xp,score,total,source_domain,source_type,source_id,reversal_of,actor_id,reason) VALUES(?,?,?, ?,0,?,'administrative','reversal',?,?,?,?)",
  ).run(
    id,
    String(grant.member_id),
    "reversal:" + grantId,
    -amount,
    grant.total ?? 0,
    grant.source_id ?? null,
    grantId,
    actorId,
    reason,
  );
  db.prepare("UPDATE guild_members SET xp=xp-?,xp_updated_at=? WHERE id=?").run(
    amount,
    new Date().toISOString(),
    String(grant.member_id),
  );
  return { already: false, id };
}
