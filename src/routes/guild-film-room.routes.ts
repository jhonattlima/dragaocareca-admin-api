import { Router } from "express";
import { z } from "zod";
import type { DatabaseSync } from "node:sqlite";
import { getDb } from "../database/sqlite";
import { guildMemberGuard, guildPrincipal } from "../guild/auth-middleware";
import { GuildAuthError } from "../guild/auth";
import {
  guildFilmShelf,
  guildFilmRoom,
  actGuildFilm,
} from "../guild/film-room";
export function createGuildFilmRoomRouter(
  database: () => DatabaseSync = getDb,
) {
  const router = Router();
  router.use(
    "/film-club",
    guildMemberGuard(database, "session"),
    (_req, res, next) => {
      res.setHeader("Cache-Control", "private, no-store");
      next();
    },
  );
  router.get("/film-club", (_req, res) =>
    res.json(guildFilmShelf(database(), guildPrincipal(res.locals))),
  );
  router.get("/film-club/:slug", (req, res) => {
    const query = z
      .object({ v: z.string().max(128).default("") })
      .parse(req.query);
    res.json(
      guildFilmRoom(
        database(),
        guildPrincipal(res.locals),
        String(req.params.slug),
        query.v,
      ),
    );
  });
  router.post("/film-club/:slug", (req, res) =>
    res.json(
      actGuildFilm(
        database(),
        guildPrincipal(res.locals),
        String(req.params.slug),
        req.body,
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
export const guildFilmRoomRouter = createGuildFilmRoomRouter();
