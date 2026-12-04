import { Router } from "express";
import { z } from "zod";
import type { DatabaseSync } from "node:sqlite";
import { getDb } from "../database/sqlite";
import { GuildAuthError } from "../guild/auth";
import { guildMemberGuard, guildPrincipal } from "../guild/auth-middleware";
import {
  healthKinds,
  getHealthProof,
  listHealthProofs,
  submitHealthProof,
} from "../guild/health-quests";
export function createGuildHealthRouter(database: () => DatabaseSync = getDb) {
  const router = Router();
  router.use(
    "/quests/health",
    guildMemberGuard(database),
    (_req, res, next) => {
      res.setHeader("Cache-Control", "private, no-store");
      next();
    },
  );
  router.get("/quests/health", (req, res) =>
    res.json(
      listHealthProofs(database(), guildPrincipal(res.locals), req.query),
    ),
  );
  router.get("/quests/health/:id", (req, res) =>
    res.json(
      getHealthProof(
        database(),
        guildPrincipal(res.locals),
        String(req.params.id),
      ),
    ),
  );
  router.post("/quests/health/:kind", (req, res) =>
    res.json(
      submitHealthProof(
        database(),
        guildPrincipal(res.locals),
        z.enum(healthKinds).parse(req.params.kind),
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
export const guildHealthRouter = createGuildHealthRouter();
