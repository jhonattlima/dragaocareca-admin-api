import type { DatabaseSync } from "node:sqlite";
import { guildMemberToolsReady } from "../database/migrations/guild-member-tools";
import { birthdayClock } from "./birthdays";
import { guildId, mutateGuild } from "./transactions";

const thresholds = [
  { xp: 1000, rarity: "Incomum" },
  { xp: 10000, rarity: "Raro" },
  { xp: 50000, rarity: "Épico" },
] as const;
const art = "/guild/achievements/";

function ensureThresholds(db: DatabaseSync) {
  for (const { xp, rarity } of thresholds) {
    if (
      db
        .prepare("SELECT 1 FROM guild_xp_achievement_rules WHERE minimum_xp=?")
        .get(xp)
    )
      continue;
    const name = xp.toLocaleString("pt-BR") + " XP";
    const existing = db
      .prepare(
        "SELECT id FROM guild_achievements WHERE scope='guild' AND lower(replace(replace(replace(name,'.',''),',',''),' ',''))=? ORDER BY created_at,id LIMIT 1",
      )
      .get(xp + "xp");
    const id = existing ? String(existing.id) : "guildxp" + xp;
    if (!existing) {
      db.prepare(
        "INSERT INTO guild_achievements(id,name,description,category,rarity,active,image_url) VALUES(?,?,?,?,?,1,?)",
      ).run(
        id,
        name,
        "Acumulou " + name + " nas atividades da Guilda.",
        "Experiência",
        rarity,
        art + "xp-" + xp + ".webp",
      );
    }
    db.prepare(
      "UPDATE guild_achievements SET rarity=?,badge_image_url=CASE WHEN badge_image_url IS NULL OR badge_image_url='' THEN ? ELSE badge_image_url END WHERE id=?",
    ).run(rarity, art + "xp-" + xp + ".webp", id);
    db.prepare(
      "INSERT INTO guild_xp_achievement_rules(minimum_xp,achievement_id) VALUES(?,?)",
    ).run(xp, id);
  }
}

function grant(
  db: DatabaseSync,
  member: string,
  achievement: string,
  date: string,
  event: string,
) {
  return db
    .prepare(
      `INSERT INTO guild_member_achievements
    (id,member_id,achievement_id,awarded_at,notes,source_domain,source_event_key)
    VALUES(?,?,?,?,'Concedido automaticamente pelo XP da Guilda.','administrative',?)
    ON CONFLICT(member_id,achievement_id) DO NOTHING`,
    )
    .run(guildId(), member, achievement, date, event).changes;
}

/** Called inside the transaction that validates and credits XP. */
export function reconcileGuildXpMilestones(
  db: DatabaseSync,
  memberId: string,
  now = new Date(),
) {
  if (!guildMemberToolsReady(db)) return 0;
  ensureThresholds(db);
  const member = db
    .prepare("SELECT xp,status,role FROM guild_members WHERE id=?")
    .get(memberId);
  if (!member || member.status !== "active" || member.role === "pending")
    return 0;
  let awarded = 0;
  const rules = db
    .prepare(
      `SELECT r.minimum_xp,r.achievement_id FROM guild_xp_achievement_rules r
    JOIN guild_achievements a ON a.id=r.achievement_id WHERE a.active=1 AND r.minimum_xp<=? ORDER BY r.minimum_xp`,
    )
    .all(Number(member.xp));
  for (const rule of rules) {
    awarded += Number(
      grant(
        db,
        memberId,
        String(rule.achievement_id),
        birthdayClock(now).day,
        "xp:" + rule.minimum_xp,
      ),
    );
  }
  return awarded;
}

/** Closed years follow the same Brasília boundaries, host exclusion and reversals as the XP ranking. */
export function reconcileGuildXpAchievements(
  db: DatabaseSync,
  now = new Date(),
) {
  if (!guildMemberToolsReady(db)) return { milestones: 0, annual: 0 };
  return mutateGuild(db, () => {
    let milestones = 0,
      annual = 0;
    for (const member of db
      .prepare(
        "SELECT id FROM guild_members WHERE status='active' AND role!='pending'",
      )
      .all()) {
      milestones += reconcileGuildXpMilestones(db, String(member.id), now);
    }
    const currentYear = Number(birthdayClock(now).day.slice(0, 4));
    for (let year = 2026; year < currentYear; year++) {
      if (
        db.prepare("SELECT 1 FROM guild_xp_year_awards WHERE year=?").get(year)
      )
        continue;
      const scores = db
        .prepare(
          `SELECT m.id,SUM(l.delta_xp) score FROM guild_members m
        JOIN guild_xp_ledger l ON l.member_id=m.id
        WHERE m.status='active' AND m.role!='pending' AND m.is_host=0
        AND l.reversal_of IS NULL AND NOT EXISTS(SELECT 1 FROM guild_xp_ledger r WHERE r.reversal_of=l.id)
        AND julianday(l.created_at)>=julianday(?) AND julianday(l.created_at)<julianday(?)
        GROUP BY m.id HAVING SUM(l.delta_xp)>0 ORDER BY score DESC,m.id`,
        )
        .all(year + "-01-01T03:00:00.000Z", year + 1 + "-01-01T03:00:00.000Z");
      if (!scores.length) continue;
      const highest = Number(scores[0]!.score);
      const winners = scores
        .filter((row) => Number(row.score) === highest)
        .map((row) => String(row.id));
      const achievement = "guildxpyear" + year;
      db.prepare(
        `INSERT INTO guild_achievements(id,name,description,category,rarity,active,image_url)
        VALUES(?,?,?,'Experiência','Lendário',1,?) ON CONFLICT(id) DO NOTHING`,
      ).run(
        achievement,
        "Campeão de XP · " + year,
        "Terminou em primeiro lugar no ranking anual de XP da Guilda em " +
          year +
          ".",
        art + "xp-campeao-anual.webp",
      );
      for (const id of winners)
        annual += Number(
          grant(db, id, achievement, year + 1 + "-01-01", "xp:year:" + year),
        );
      db.prepare(
        "INSERT INTO guild_xp_year_awards(year,score,winner_ids,achievement_id,closed_at) VALUES(?,?,?,?,?)",
      ).run(
        year,
        highest,
        JSON.stringify(winners),
        achievement,
        now.toISOString(),
      );
    }
    return { milestones, annual };
  });
}
