import { reconcileGuildJourney, creditGuildXp } from "./progression";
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
      creditGuildXp(db, {
        memberId: principal.id,
        eventKey,
        xp: 10,
        score: 1,
        total: 1,
        domain: "community",
        type: "film-review",
        sourceId: target,
        filmReward: true,
      });
    }
    reconcileGuildJourney(db, principal.id);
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
