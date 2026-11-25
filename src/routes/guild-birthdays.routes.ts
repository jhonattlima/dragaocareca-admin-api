import { Router } from "express";
import { z } from "zod";
import type { DatabaseSync } from "node:sqlite";
import { getDb } from "../database/sqlite";
import { GuildAuthError } from "../guild/auth";
import { guildMemberGuard, guildPrincipal } from "../guild/auth-middleware";
import {
  guildBirthdays,
  setGuildBirthday,
  listBirthdayWishes,
  saveBirthdayWish,
} from "../guild/birthdays";
export function createGuildBirthdayRouter(
  database: () => DatabaseSync = getDb,
) {
  const router = Router();
  router.use("/birthdays", (_req, res, next) => {
    res.setHeader("Cache-Control", "private, no-store");
    next();
  });
  router.get("/birthdays", guildMemberGuard(database), (_req, res) =>
    res.json(guildBirthdays(database())),
  );
  router.post(
    "/birthdays/date",
    guildMemberGuard(database, "session"),
    (req, res) =>
      res.json(
        setGuildBirthday(database(), guildPrincipal(res.locals), req.body),
      ),
  );
  router.post("/birthdays/wish", guildMemberGuard(database), (req, res) =>
    res.json(
      saveBirthdayWish(database(), guildPrincipal(res.locals), req.body),
    ),
  );
  router.get("/birthdays/wishes", guildMemberGuard(database), (req, res) => {
    const { limit, offset, recipient } = z
      .object({
        limit: z.coerce.number().int().min(1).max(100).default(100),
        offset: z.coerce.number().int().min(0).max(10000).default(0),
        recipient: z.string().max(128).optional(),
      })
      .parse(req.query);
    res.json({
      items: listBirthdayWishes(database(), limit, offset, recipient),
      limit,
      offset,
    });
  });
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
export const guildBirthdayRouter = createGuildBirthdayRouter();
