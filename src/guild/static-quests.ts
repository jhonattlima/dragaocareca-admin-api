import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { GuildAuthError, type GuildPrincipal } from "./auth";
import { mutateGuild } from "./transactions";
import { creditGuildXp, reconcileGuildJourney } from "./progression";
import quests = require("./quest-catalog.cjs");
const input = z
  .object({
    answers: z.array(z.number().int().min(-1).max(100)).max(100).default([]),
  })
  .strict();
export function submitStaticQuest(
  db: DatabaseSync,
  p: GuildPrincipal,
  key: string,
  body: unknown,
) {
  if (p.status !== "active" || p.role === "pending")
    throw new GuildAuthError("membership_pending", 403);
  const value = input.parse(body),
    quest = quests.findQuest(key);
  if (!quest || !quests.playable(quest))
    throw new GuildAuthError("quest_unavailable", 404);
  if (!["quiz", "task"].includes(quest.kind))
    throw new GuildAuthError("quest_requires_domain_action", 400);
  return mutateGuild(db, () => {
    const old = db
      .prepare(
        "SELECT delta_xp,score,total FROM guild_xp_ledger WHERE member_id=? AND event_key=?",
      )
      .get(p.id, key);
    if (old)
      return {
        already: true,
        xp: Number(old.delta_xp),
        score: Number(old.score),
        total: Number(old.total),
      };
    let result: { xp: number; score: number; total: number; answers: unknown };
    if (quest.kind === "quiz") {
      const graded = quests.gradeQuiz(quest, value.answers);
      result = {
        xp: graded.xp,
        score: graded.score,
        total: graded.total,
        answers: graded.picks,
      };
    } else {
      const profile = db
        .prepare(
          "SELECT character_name,species,class_name FROM guild_members WHERE id=?",
        )
        .get(p.id)!;
      const ready =
        quest.task === "sheet"
          ? ["character_name", "species", "class_name"].every((k) =>
              String(profile[k] || "").trim(),
            )
          : Boolean(
              db
                .prepare(
                  "SELECT 1 FROM guild_top5_entries WHERE member_id=? LIMIT 1",
                )
                .get(p.id),
            );
      if (!ready) throw new GuildAuthError("quest_not_completed", 409);
      result = { xp: quest.xp, score: 1, total: 1, answers: [] };
    }
    creditGuildXp(db, {
      memberId: p.id,
      eventKey: key,
      xp: result.xp,
      score: result.score,
      total: result.total,
      domain: "mission",
      type: "static-quest",
      sourceId: key,
      answers: result.answers,
    });
    reconcileGuildJourney(db, p.id);
    return {
      already: false,
      xp: result.xp,
      score: result.score,
      total: result.total,
    };
  });
}
