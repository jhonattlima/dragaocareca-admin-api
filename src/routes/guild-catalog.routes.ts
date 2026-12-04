import { Router } from "express";
import { z } from "zod";
import type { DatabaseSync } from "node:sqlite";
import { getDb } from "../database/sqlite";
import { GuildAuthError } from "../guild/auth";
import { guildMemberGuard, guildPrincipal } from "../guild/auth-middleware";
import { publicFileUrl } from "../guild/members";
import {
  saveAchievement,
  saveFilm,
  saveFilmSession,
  awardAchievement,
  removeAchievementAward,
} from "../guild/catalog-admin";
const page = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(100),
  offset: z.coerce.number().int().min(0).max(10000).default(0),
  member_id: z.string().max(128).optional(),
});
export function createGuildCatalogRouter(database: () => DatabaseSync = getDb) {
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  router.get(
    "/admin/achievements",
    guildMemberGuard(database, "admin"),
    (req, res) => {
      const { limit, offset } = page.parse(req.query);
      const items = database()
        .prepare(
          "SELECT * FROM guild_achievements ORDER BY name,id LIMIT ? OFFSET ?",
        )
        .all(limit, offset)
        .map((row) => ({
          ...row,
          active: Boolean(row.active),
          image_url: publicFileUrl(row.image_file_id, row.image_url),
        }));
      res.json({ items, limit, offset });
    },
  );
  router.get(
    "/admin/achievements/:id",
    guildMemberGuard(database, "admin"),
    (req, res) => {
      const row = database()
        .prepare("SELECT * FROM guild_achievements WHERE id=?")
        .get(String(req.params.id));
      if (!row) throw new GuildAuthError("achievement_not_found", 404);
      res.json({
        ...row,
        active: Boolean(row.active),
        image_url: publicFileUrl(row.image_file_id, row.image_url),
      });
    },
  );
  router.post(
    "/admin/achievements",
    guildMemberGuard(database, "admin"),
    (req, res) =>
      res
        .status(201)
        .json(
          saveAchievement(database(), guildPrincipal(res.locals), req.body),
        ),
  );
  router.patch(
    "/admin/achievements/:id",
    guildMemberGuard(database, "admin"),
    (req, res) =>
      res.json(
        saveAchievement(
          database(),
          guildPrincipal(res.locals),
          req.body,
          String(req.params.id),
        ),
      ),
  );
  router.get(
    "/admin/member-achievements",
    guildMemberGuard(database, "admin"),
    (req, res) => {
      const query = page.parse(req.query);
      res.json({
        items: database()
          .prepare(
            "SELECT * FROM guild_member_achievements WHERE (? IS NULL OR member_id=?) ORDER BY awarded_at DESC,id LIMIT ? OFFSET ?",
          )
          .all(
            query.member_id ?? null,
            query.member_id ?? null,
            query.limit,
            query.offset,
          ),
        limit: query.limit,
        offset: query.offset,
      });
    },
  );
  router.post(
    "/admin/member-achievements",
    guildMemberGuard(database, "admin"),
    (req, res) =>
      res
        .status(201)
        .json(
          awardAchievement(database(), guildPrincipal(res.locals), req.body),
        ),
  );
  router.delete(
    "/admin/member-achievements/:id",
    guildMemberGuard(database, "admin"),
    (req, res) => {
      removeAchievementAward(
        database(),
        guildPrincipal(res.locals),
        String(req.params.id),
      );
      res.sendStatus(204);
    },
  );
  router.get("/member-achievements", (req, res) => {
    const query = page.parse(req.query);
    const items = database()
      .prepare(
        "SELECT a.id,a.member_id,a.achievement_id,a.awarded_at,f.name,f.description,f.rarity,f.category,f.scope,f.game_key,f.image_file_id,f.image_url,f.badge_image_url FROM guild_member_achievements a JOIN guild_achievements f ON f.id=a.achievement_id JOIN guild_members m ON m.id=a.member_id WHERE f.active=1 AND m.status='active' AND m.role IN ('admin','guilder','teleouvinte') AND (? IS NULL OR a.member_id=?) ORDER BY a.awarded_at DESC,a.id LIMIT ? OFFSET ?",
      )
      .all(
        query.member_id ?? null,
        query.member_id ?? null,
        query.limit,
        query.offset,
      )
      .map(({ image_file_id, ...row }) => ({
        ...row,
        image_url: publicFileUrl(image_file_id, row.image_url),
      }));
    res.json({ items, limit: query.limit, offset: query.offset });
  });
  router.get(
    "/admin/audit",
    guildMemberGuard(database, "admin"),
    (req, res) => {
      const { limit, offset } = page.parse(req.query);
      res.json({
        items: database()
          .prepare(
            "SELECT * FROM guild_audit_log ORDER BY created_at DESC,id LIMIT ? OFFSET ?",
          )
          .all(limit, offset)
          .map((row) => ({
            ...row,
            details: row.details ? JSON.parse(String(row.details)) : null,
          })),
        limit,
        offset,
      });
    },
  );
  router.post("/films", guildMemberGuard(database, "admin"), (req, res) =>
    res
      .status(201)
      .json(saveFilm(database(), guildPrincipal(res.locals), req.body)),
  );
  router.patch("/films/:id", guildMemberGuard(database, "admin"), (req, res) =>
    res.json(
      saveFilm(
        database(),
        guildPrincipal(res.locals),
        req.body,
        String(req.params.id),
      ),
    ),
  );
  router.post(
    "/film-sessions",
    guildMemberGuard(database, "admin"),
    (req, res) =>
      res
        .status(201)
        .json(
          saveFilmSession(database(), guildPrincipal(res.locals), req.body),
        ),
  );
  router.patch(
    "/film-sessions/:id",
    guildMemberGuard(database, "admin"),
    (req, res) =>
      res.json(
        saveFilmSession(
          database(),
          guildPrincipal(res.locals),
          req.body,
          String(req.params.id),
        ),
      ),
  );
  router.use(
    (
      error: unknown,
      _req: import("express").Request,
      res: import("express").Response,
      next: import("express").NextFunction,
    ) => {
      if (error instanceof GuildAuthError) {
        res.status(error.status).json({ code: error.code });
        return;
      }
      next(error);
    },
  );
  return router;
}
export const guildCatalogRouter = createGuildCatalogRouter();
