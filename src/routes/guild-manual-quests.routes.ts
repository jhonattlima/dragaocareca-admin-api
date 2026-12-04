import { Router } from "express";
import { z } from "zod";
import type { DatabaseSync } from "node:sqlite";
import { getDb } from "../database/sqlite";
import { GuildAuthError } from "../guild/auth";
import { guildMemberGuard, guildPrincipal } from "../guild/auth-middleware";
import {
  listManualQuests,
  getManualQuest,
  getManualSubmission,
  saveManualQuest,
  submitManualQuest,
  revokeManualQuest,
  manualQuestDto,
  manualSubmissionDto,
} from "../guild/manual-quests";
const page = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(100),
  offset: z.coerce.number().int().min(0).max(10000).default(0),
});
export function createGuildManualQuestRouter(
  database: () => DatabaseSync = getDb,
) {
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "private, no-store");
    next();
  });
  router.get("/manual-quests", guildMemberGuard(database), (req, res) => {
    const { limit, offset } = page.parse(req.query);
    res.json(
      listManualQuests(database(), guildPrincipal(res.locals), limit, offset),
    );
  });
  router.get("/manual-quests/:id", guildMemberGuard(database), (req, res) =>
    res.json(
      getManualQuest(
        database(),
        guildPrincipal(res.locals),
        String(req.params.id),
      ),
    ),
  );
  router.post(
    "/manual-quests",
    guildMemberGuard(database, "admin"),
    (req, res) =>
      res
        .status(201)
        .json(
          saveManualQuest(database(), guildPrincipal(res.locals), req.body),
        ),
  );
  router.patch(
    "/manual-quests/:id",
    guildMemberGuard(database, "admin"),
    (req, res) =>
      res.json(
        saveManualQuest(
          database(),
          guildPrincipal(res.locals),
          req.body,
          String(req.params.id),
        ),
      ),
  );
  router.get(
    "/me/manual-submissions",
    guildMemberGuard(database),
    (req, res) => {
      const { limit, offset } = page.parse(req.query);
      res.json({
        items: database()
          .prepare(
            "SELECT * FROM guild_manual_submissions WHERE member_id=? ORDER BY created_at DESC,id LIMIT ? OFFSET ?",
          )
          .all(guildPrincipal(res.locals).id, limit, offset)
          .map(manualSubmissionDto),
        limit,
        offset,
      });
    },
  );
  router.get(
    "/manual-submissions/:id",
    guildMemberGuard(database),
    (req, res) =>
      res.json(
        getManualSubmission(
          database(),
          guildPrincipal(res.locals),
          String(req.params.id),
        ),
      ),
  );
  router.post("/manual-submissions", guildMemberGuard(database), (req, res) =>
    res
      .status(201)
      .json(
        submitManualQuest(database(), guildPrincipal(res.locals), req.body),
      ),
  );
  router.post(
    "/manual-submissions/:id/revoke",
    guildMemberGuard(database, "admin"),
    (req, res) =>
      res.json(
        revokeManualQuest(
          database(),
          guildPrincipal(res.locals),
          String(req.params.id),
          req.body,
        ),
      ),
  );
  router.get(
    "/admin/manual-quests",
    guildMemberGuard(database, "admin"),
    (req, res) => {
      const { limit, offset } = page.parse(req.query);
      res.json({
        items: database()
          .prepare(
            "SELECT * FROM guild_manual_quests ORDER BY created_at,id LIMIT ? OFFSET ?",
          )
          .all(limit, offset)
          .map(manualQuestDto),
        limit,
        offset,
      });
    },
  );
  router.get(
    "/admin/manual-submissions",
    guildMemberGuard(database, "admin"),
    (req, res) => {
      const { limit, offset } = page.parse(req.query);
      res.json({
        items: database()
          .prepare(
            "SELECT * FROM guild_manual_submissions ORDER BY created_at DESC,id LIMIT ? OFFSET ?",
          )
          .all(limit, offset)
          .map(manualSubmissionDto),
        limit,
        offset,
      });
    },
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
export const guildManualQuestRouter = createGuildManualQuestRouter();
