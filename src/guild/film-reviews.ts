import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { GuildAuthError, type GuildPrincipal } from "./auth";
import { auditGuild } from "./community";
import { guildId, mutateGuild } from "./transactions";
const reviewInput = z
  .object({
    film_id: z.string().min(1).max(128),
    member_id: z.string().min(1).max(128),
    rating: z.number().min(0).max(10).multipleOf(0.5),
    comment: z.string().max(2000).default(""),
  })
  .strict();
function grantFilmJourney(
  db: DatabaseSync,
  memberId: string,
  eventKey: string,
) {
  const day = new Date(Date.now() - 10800000).toISOString().slice(0, 10);
  for (const feat of ["questfirst00001", "filmcritic00001"]) {
    if (
      !db
        .prepare("SELECT 1 FROM guild_achievements WHERE id=? AND active=1")
        .get(feat)
    )
      continue;
    db.prepare(
      "INSERT INTO guild_member_achievements(id,member_id,achievement_id,awarded_at,notes,source_domain,source_event_key) VALUES(?,?,?,?,'Concedido automaticamente a partir do histórico da Guilda.','community',?) ON CONFLICT(member_id,achievement_id) DO NOTHING",
    ).run(guildId(), memberId, feat, day, eventKey);
  }
}
export function saveFilmReview(
  db: DatabaseSync,
  principal: GuildPrincipal,
  input: unknown,
  id?: string,
) {
  const values = reviewInput.parse(input);
  if (!["guilder", "admin"].includes(principal.role))
    throw new GuildAuthError("guilder_required", 403);
  if (values.member_id !== principal.id)
    throw new GuildAuthError("review_not_owned", 403);
  return mutateGuild(db, () => {
    if (!db.prepare("SELECT 1 FROM guild_films WHERE id=?").get(values.film_id))
      throw new GuildAuthError("film_not_found", 404);
    const previous = id
      ? db.prepare("SELECT * FROM guild_film_reviews WHERE id=?").get(id)
      : null;
    if (id && !previous) throw new GuildAuthError("review_not_found", 404);
    if (
      previous &&
      (previous.member_id !== principal.id ||
        previous.film_id !== values.film_id)
    )
      throw new GuildAuthError("review_identity_immutable", 403);
    if (
      !id &&
      db
        .prepare(
          "SELECT 1 FROM guild_film_reviews WHERE member_id=? AND film_id=?",
        )
        .get(principal.id, values.film_id)
    )
      throw new GuildAuthError("review_already_exists", 409);
    const target = id ?? guildId();
    if (previous)
      db.prepare(
        "UPDATE guild_film_reviews SET rating=?,comment=?,updated_at=? WHERE id=?",
      ).run(values.rating, values.comment, new Date().toISOString(), target);
    else {
      db.prepare(
        "INSERT INTO guild_film_reviews(id,member_id,film_id,rating,comment) VALUES(?,?,?,?,?)",
      ).run(
        target,
        principal.id,
        values.film_id,
        values.rating,
        values.comment,
      );
      // Keep the exact imported event key so recreating an old vote cannot pay twice.
      const eventKey = "filmao@" + values.film_id;
      const award = db
        .prepare(
          "INSERT INTO guild_xp_ledger(id,member_id,event_key,delta_xp,score,total,film_reward,source_domain,source_type,source_id) VALUES(?,?,?,10,1,1,1,'community','film-review',?) ON CONFLICT(member_id,event_key) DO NOTHING",
        )
        .run(guildId(), principal.id, eventKey, target);
      if (award.changes)
        db.prepare(
          "UPDATE guild_members SET xp=xp+10,xp_updated_at=? WHERE id=?",
        ).run(new Date().toISOString(), principal.id);
      grantFilmJourney(db, principal.id, eventKey);
    }
    auditGuild(
      db,
      principal,
      previous ? "review.updated" : "review.created",
      "film-review",
      target,
    );
    return db
      .prepare("SELECT * FROM guild_film_reviews WHERE id=?")
      .get(target)!;
  });
}
export function removeFilmReview(
  db: DatabaseSync,
  principal: GuildPrincipal,
  id: string,
) {
  if (principal.role !== "admin")
    throw new GuildAuthError("guild_admin_required", 403);
  return mutateGuild(db, () => {
    if (
      !db.prepare("DELETE FROM guild_film_reviews WHERE id=?").run(id).changes
    )
      throw new GuildAuthError("review_not_found", 404);
    // Historical reward remains paid, matching source behavior; re-creation does not pay again.
    auditGuild(db, principal, "review.deleted", "film-review", id);
  });
}
