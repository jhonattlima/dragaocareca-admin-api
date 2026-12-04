import { Router } from "express";
import type { DatabaseSync } from "node:sqlite";
import { getDb } from "../database/sqlite";
import { GuildAuthError } from "../guild/auth";
import { guildMemberGuard, guildPrincipal } from "../guild/auth-middleware";
import {
  issueTavernTicket,
  cuddleGuildBebeholder,
  redeemTavernTicket,
  tavernDiscovery,
  verifyTavernIngress,
} from "../guild/tavern";
export function createGuildTavernRouter(
  database: () => DatabaseSync = getDb,
  secret = process.env.GUILD_TAVERN_SECRET ?? process.env.TAVERNA_SECRET ?? "",
) {
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "private, no-store");
    next();
  });
  router.post("/tavern/bebeholder", guildMemberGuard(database), (_req, res) =>
    res.json(cuddleGuildBebeholder(database(), guildPrincipal(res.locals))),
  );
  router.post("/tavern/tickets", guildMemberGuard(database), (_req, res) => {
    if (secret.length < 32)
      throw new GuildAuthError("tavern_not_configured", 503);
    res.json(issueTavernTicket(database(), guildPrincipal(res.locals)));
  });
  router.use("/internal/tavern", (req, _res, next) => {
    verifyTavernIngress(database(), secret, req.method, req.path, req.body, {
      timestamp: req.get("X-Guild-Timestamp"),
      nonce: req.get("X-Guild-Nonce"),
      signature: req.get("X-Guild-Signature"),
    });
    next();
  });
  router.post("/internal/tavern/redeem", (req, res) =>
    res.json(redeemTavernTicket(database(), req.body)),
  );
  router.post("/internal/tavern/discover", (req, res) =>
    res.json(tavernDiscovery(database(), req.body)),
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
export const guildTavernRouter = createGuildTavernRouter();
