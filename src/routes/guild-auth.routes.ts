import { guildFileForMember } from "../guild/files";
import { Router } from "express";
import { z } from "zod";
import type { DatabaseSync } from "node:sqlite";
import { config } from "../config/env";
import { getDb } from "../database/sqlite";
import { guildAuthReady } from "../database/migrations/guild-auth";
import {
  enabledGuildProviders,
  startGuildOidc,
  startGuildAccountLink,
  finishGuildOidc,
  ownGuildProfile,
  GuildAuthError,
  type GuildAuthSettings,
} from "../guild/auth";
import { guildMemberGuard, guildPrincipal } from "../guild/auth-middleware";

const start = z
  .object({
    provider: z.enum(["telegram", "google"]),
    redirectUri: z.url().max(2048),
    codeChallenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  })
  .strict();
const finish = z
  .object({
    flowId: z.string().regex(/^[a-z0-9]{15}$/),
    state: z.string().min(32).max(256),
    code: z.string().min(1).max(4096),
    verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
  })
  .strict();

export function createGuildAuthRouter(
  database: () => DatabaseSync = getDb,
  settings: GuildAuthSettings = config.guild,
  request: typeof fetch = fetch,
) {
  const router = Router();
  const starts = new Map<string, { time: number; count: number }>();
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "private, no-store");
    next();
  });
  router.use((_req, res, next) => {
    if (!guildAuthReady(database())) {
      res.status(503).json({ code: "guild_auth_not_provisioned" });
      return;
    }
    next();
  });
  router.get("/auth/phone/channels", (_req, res) => res.json({ channels: [] }));
  router.get("/auth/providers", (_req, res) =>
    res.json({
      providers: enabledGuildProviders(settings),
      sessionSeconds: settings.sessionSeconds,
    }),
  );
  router.get("/me/auth/providers", guildMemberGuard(database), (_req, res) =>
    res.json({
      providers: database()
        .prepare(
          "SELECT provider,verified_at FROM guild_identities WHERE member_id=? ORDER BY provider",
        )
        .all(guildPrincipal(res.locals).id),
      available: enabledGuildProviders(settings),
    }),
  );
  router.post("/me/auth/oidc/start", guildMemberGuard(database), (req, res) =>
    res.json(
      startGuildAccountLink(
        database(),
        settings,
        guildPrincipal(res.locals),
        start.parse(req.body),
      ),
    ),
  );
  router.post("/auth/oidc/start", (req, res) => {
    const key = req.ip ?? "unknown",
      now = Date.now(),
      previous = starts.get(key);
    const hit =
      previous && previous.time > now - 60000
        ? previous
        : { time: now, count: 0 };
    if (hit.count >= 30) {
      res.status(429).json({ code: "login_rate_limited" });
      return;
    }
    if (starts.size >= 5000)
      for (const [ip, entry] of starts)
        if (entry.time < now - 60000) starts.delete(ip);
    if (starts.size >= 5000 && !starts.has(key)) {
      res.status(429).json({ code: "login_rate_limited" });
      return;
    }
    hit.count++;
    starts.set(key, hit);
    res.json(startGuildOidc(database(), settings, start.parse(req.body)));
  });
  router.post("/auth/oidc/finish", async (req, res) => {
    res.json(
      await finishGuildOidc(
        database(),
        settings,
        finish.parse(req.body),
        request,
        req.headers.authorization,
      ),
    );
  });
  router.get("/me", guildMemberGuard(database, "session"), (_req, res) =>
    res.json({
      profile: ownGuildProfile(database(), guildPrincipal(res.locals).id),
    }),
  );
  router.get(
    "/files/:fileId",
    guildMemberGuard(database, "session"),
    (req, res) => {
      const parsed = z
        .string()
        .regex(/^[a-zA-Z0-9_-]{1,128}$/)
        .safeParse(req.params.fileId);
      if (!parsed.success) {
        res.sendStatus(404);
        return;
      }
      const file = guildFileForMember(
        database(),
        config.guild.storageRoot,
        parsed.data,
        guildPrincipal(res.locals),
      );
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.type(file.mimeType).sendFile(file.filename);
    },
  );
  router.post(
    "/auth/logout",
    guildMemberGuard(database, "session"),
    (_req, res) => {
      database()
        .prepare("UPDATE guild_sessions SET revoked_at=? WHERE id=?")
        .run(new Date().toISOString(), guildPrincipal(res.locals).sessionId);
      res.status(204).end();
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
export const guildAuthRouter = createGuildAuthRouter();
