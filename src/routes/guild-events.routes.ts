import { submitStaticQuest } from "../guild/static-quests";
import { guildRankings } from "../guild/rankings";
import { Router } from "express";
import type { DatabaseSync } from "node:sqlite";
import { getDb } from "../database/sqlite";
import { GuildAuthError } from "../guild/auth";
import { guildMemberGuard, guildPrincipal } from "../guild/auth-middleware";
import {
  eventAdministration,
  eventParticipation,
  ownScrollArchive,
  publicEvents,
  saveEvent,
  saveScrollDefinition,
  saveFoundScroll,
} from "../guild/events";
export function createGuildEventRouter(database: () => DatabaseSync = getDb) {
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "private, no-store");
    next();
  });
  router.post("/quests/:key/submit", guildMemberGuard(database), (req, res) =>
    res.json(
      submitStaticQuest(
        database(),
        guildPrincipal(res.locals),
        String(req.params.key),
        req.body,
      ),
    ),
  );
  router.get("/rankings", guildMemberGuard(database), (req, res) =>
    res.json(guildRankings(database(), guildPrincipal(res.locals), req.query)),
  );
  router.get("/events", guildMemberGuard(database), (_req, res) =>
    res.json({ items: publicEvents(database(), guildPrincipal(res.locals)) }),
  );
  router.get(
    "/me/scroll-discoveries",
    guildMemberGuard(database),
    (_req, res) =>
      res.json({
        items: ownScrollArchive(database(), guildPrincipal(res.locals)),
      }),
  );
  router.get(
    "/admin/events/overview",
    guildMemberGuard(database, "admin"),
    (_req, res) =>
      res.json(eventAdministration(database(), guildPrincipal(res.locals))),
  );
  router.get(
    "/admin/events/participation",
    guildMemberGuard(database, "admin"),
    (_req, res) =>
      res.json({
        items: eventParticipation(database(), guildPrincipal(res.locals)),
      }),
  );
  router.post("/events", guildMemberGuard(database, "admin"), (req, res) =>
    res
      .status(201)
      .json(saveEvent(database(), guildPrincipal(res.locals), req.body)),
  );
  router.patch("/events/:id", guildMemberGuard(database, "admin"), (req, res) =>
    res.json(
      saveEvent(
        database(),
        guildPrincipal(res.locals),
        req.body,
        String(req.params.id),
      ),
    ),
  );
  router.post("/scrolls", guildMemberGuard(database, "admin"), (req, res) =>
    res
      .status(201)
      .json(
        saveScrollDefinition(database(), guildPrincipal(res.locals), req.body),
      ),
  );
  router.patch(
    "/scrolls/:id",
    guildMemberGuard(database, "admin"),
    (req, res) =>
      res.json(
        saveScrollDefinition(
          database(),
          guildPrincipal(res.locals),
          req.body,
          String(req.params.id),
        ),
      ),
  );
  router.post(
    "/scroll-discoveries/:id/save",
    guildMemberGuard(database),
    (req, res) =>
      res.json(
        saveFoundScroll(
          database(),
          guildPrincipal(res.locals),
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
export const guildEventRouter = createGuildEventRouter();
