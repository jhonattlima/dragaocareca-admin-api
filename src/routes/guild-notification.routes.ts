import { timingSafeEqual } from "node:crypto";
import { Router } from "express";
import type { DatabaseSync } from "node:sqlite";
import { getDb } from "../database/sqlite";
import { guildMemberGuard, guildPrincipal } from "../guild/auth-middleware";
import { GuildAuthError } from "../guild/auth";
import { acknowledgeGuildPushDelivery, claimGuildPushDeliveries, getGuildNotifications, updateGuildNotifications } from "../guild/notifications";

function serverSecret(value: string | undefined) {
  const expected = process.env.PUSH_DISPATCH_SECRET ?? "";
  return expected.length >= 32 && typeof value === "string" && expected.length === value.length && timingSafeEqual(Buffer.from(expected), Buffer.from(value));
}

export function createGuildNotificationRouter(database: () => DatabaseSync = getDb) {
  const router = Router();
  router.use((_req, res, next) => { res.setHeader("Cache-Control", "private, no-store"); next(); });
  router.get("/notifications/preferences", guildMemberGuard(database, "session"), (_req, res) => res.json(getGuildNotifications(database(), guildPrincipal(res.locals))));
  router.post("/notifications/preferences", guildMemberGuard(database, "session"), (req, res) => res.json(updateGuildNotifications(database(), guildPrincipal(res.locals), req.body)));
  router.post("/internal/notifications/dispatch", (req, res) => {
    if (!serverSecret(req.get("X-Guild-Dispatch"))) throw new GuildAuthError("guild_internal_forbidden", 403);
    if (req.body?.ack) res.json(acknowledgeGuildPushDelivery(database(), { ...req.body.ack }));
    else res.json({ jobs: claimGuildPushDeliveries(database()) });
  });
  return router;
}

export const guildNotificationRouter = createGuildNotificationRouter();
