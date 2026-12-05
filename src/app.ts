import {guildTavernRouter} from './routes/guild-tavern.routes';
import { guildNotificationRouter } from "./routes/guild-notification.routes";
import { guildEventRouter } from "./routes/guild-events.routes";
import { guildManualQuestRouter } from "./routes/guild-manual-quests.routes";
import { guildHealthRouter } from "./routes/guild-health.routes";
import { guildGamesRouter } from "./routes/guild-games.routes";
import { guildBirthdayRouter } from "./routes/guild-birthdays.routes";
import { guildFilmRoomRouter } from "./routes/guild-film-room.routes";
import { guildCatalogRouter } from "./routes/guild-catalog.routes";
import { guildCommunityRouter } from "./routes/guild-community.routes";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import morgan from "morgan";
import swaggerUi from "swagger-ui-express";
import { ZodError } from "zod";
import { config } from "./config/env";
import { swaggerSpec } from "./docs/openapi";
import { authRouter } from "./routes/auth.routes";
import { guildAuthRouter } from "./routes/guild-auth.routes";
import { guildRouter } from "./routes/guild.routes";
import { assetsRouter } from "./routes/assets.routes";
import {
  episodesRouter,
  redactTrailerPreviewGrantFromUrl,
} from "./routes/episodes.routes";
import { feedRouter } from "./routes/feed.routes";
import { metricsRouter } from "./routes/metrics.routes";
import { metaConnectionRouter } from "./routes/meta-connection.routes";
import { publicEpisodesRouter } from "./routes/public-episodes.routes";
import { publicSiteRouter } from "./routes/public-site.routes";
import { publicSupportersRouter } from "./routes/public-supporters.routes";
import { internalPromotionMediaRouter } from "./routes/internal-promotion-media.routes";
import { internalEpisodeRouter } from "./routes/internal-episode.routes";
import { internalPublicationRouter } from "./routes/internal-publication.routes";
import { episodeRepository } from "./database/repositories/episode.repository";
import { trailerCandidateRepository } from "./database/repositories/trailer-candidate.repository";
import fs from "node:fs";
import { getEpisodeProviderMedia } from "./services/episode-promotion-media.service";
import { getEpisodeMediaFinalPath } from "./services/episode-media-layout.service";
import { GuildAuthError } from "./guild/auth";

export { beginCandidateLifecycleStartup, markCandidateCleanupFailed, markCandidateCleanupReady, markCandidateRecoveryFailed, markCandidateRecoveryReady } from "./runtime/candidate-lifecycle";
import { candidateLifecycleState } from "./runtime/candidate-lifecycle";
import { getDb } from "./database/sqlite";
import { getRuntimeRole, isRuntimeDraining, runtimeMetadata } from "./runtime/lifecycle";

export const app = express();

const isProviderMediaExposed = (episodeId: number): boolean => {
  if (!config.meta.providerMediaExposureEnabled) return false;
  if (
    config.meta.providerMediaEpisodeId > 0 &&
    episodeId === config.meta.providerMediaEpisodeId
  )
    return true;

  // Trailers are promotional assets and must be fetchable by Instagram and
  // Facebook immediately after an episode is saved, even when the full
  // episode is scheduled for a later release. The episode audio remains
  // protected by the normal feed/publication gates.
  const episode = episodeRepository.findByEpisodeId(episodeId);
  return Boolean(
    episode &&
    !episode.isDraft &&
    fs.existsSync(getEpisodeMediaFinalPath(episodeId, "trailerVideo")),
  );
};

app.use(helmet());
app.use(
  cors({
    exposedHeaders: ["Content-Disposition", "X-Missing-Artifacts"],
  }),
);
morgan.token("redacted-url", (req) => {
  const request = req as typeof req & { originalUrl?: string };
  return redactTrailerPreviewGrantFromUrl(request.originalUrl ?? req.url ?? "");
});
app.use(
  morgan(
    "[:date[iso]] :method :redacted-url :status :response-time ms - :res[content-length]",
  ),
);
app.use(express.json({ limit: "4mb" }));
app.use("/media/episodes/:episodeId/trailer.mp4", (req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  if (
    req.method === "GET" &&
    isProviderMediaExposed(Number(req.params.episodeId))
  ) {
    void getEpisodeProviderMedia(Number(req.params.episodeId))
      .then((media) => {
        const range = req.get("range");
        const match = range ? /^bytes=(\d*)-(\d*)$/.exec(range) : null;
        let start = 0;
        let end = media.byteCount - 1;
        if (range && (!match || (!match[1] && !match[2]))) {
          res
            .status(416)
            .setHeader("Content-Range", `bytes */${media.byteCount}`)
            .end();
          return;
        }
        if (match?.[1]) start = Number(match[1]);
        if (match?.[2]) end = Number(match[2]);
        if (
          !Number.isSafeInteger(start) ||
          !Number.isSafeInteger(end) ||
          start > end ||
          start >= media.byteCount
        ) {
          res
            .status(416)
            .setHeader("Content-Range", `bytes */${media.byteCount}`)
            .end();
          return;
        }
        end = Math.min(end, media.byteCount - 1);
        res.status(range ? 206 : 200).set({
          "Content-Type": media.mimeType,
          "Content-Length": String(end - start + 1),
          "Accept-Ranges": "bytes",
          ...(range
            ? { "Content-Range": `bytes ${start}-${end}/${media.byteCount}` }
            : {}),
        });
        fs.createReadStream(media.filePath, { start, end })
          .on("error", () => res.destroy())
          .pipe(res);
      })
      .catch(() =>
        res.status(404).json({ message: "Media resource is unavailable." }),
      );
    return;
  }
  next();
});
app.use("/media/episodes/:episodeId/trailer.mp4", (_req, res) => {
  res.status(404).json({ message: "Media resource is unavailable." });
});
app.use(
  "/media",
  express.static(config.media.storageRoot, {
    setHeaders: (res) =>
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin"),
  }),
);
app.use("/internal/promotion-media", internalPromotionMediaRouter);
app.use("/internal/v1", internalEpisodeRouter);
app.use("/internal/publication", internalPublicationRouter);

// Cheap local readiness: SQLite only, never provider probes or queued-job scans.
app.get("/ready", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const release = runtimeMetadata();
  try {
    getDb().prepare("SELECT 1").get();
    const ready = release.phase === "ready" && !isRuntimeDraining();
    res.status(ready ? 200 : 503).json({ status: ready ? "ready" : "unavailable", release });
  } catch {
    res.status(503).json({ status: "unavailable", release });
  }
});

app.get("/health", async (_req, res, next) => {
  try {
    const missingTelegramConfig: string[] = [];
    if (!config.telegram.botToken)
      missingTelegramConfig.push("TELEGRAM_BOT_TOKEN");
    if (!config.telegram.chatId) missingTelegramConfig.push("TELEGRAM_CHAT_ID");
    if (config.telegram.pollIntervalMs <= 0)
      missingTelegramConfig.push("TELEGRAM_POLL_INTERVAL_MS");
    const botEnabled = missingTelegramConfig.length === 0;
    const now = new Date();
    const nextPendingEpisode = episodeRepository.findNextScheduled(now);
    const { recovery: candidateRecoveryState, cleanup: candidateCleanupState } = candidateLifecycleState();
    const candidateWorkerEnabled = config.trailerCandidateRenderEnabled;
    const candidateLifecycleReady =
      candidateWorkerEnabled &&
      candidateRecoveryState === "ready" &&
      candidateCleanupState === "ready";

    res.json({
      status: "ok",
      release: runtimeMetadata(),
      uptime: process.uptime(),
      bot: {
        enabled: botEnabled,
        running: botEnabled && getRuntimeRole() !== "http",
        reason: botEnabled
          ? null
          : `Missing or disabled Telegram config: ${missingTelegramConfig.join(", ")}`,
        pendingLaunchNotifications:
          episodeRepository.getPendingLaunchNotifications().length,
        lastQueuedAt: null,
        nextPendingEpisode: nextPendingEpisode
          ? {
              episodeId: nextPendingEpisode.episodeId,
              title: nextPendingEpisode.title,
              pubDate: nextPendingEpisode.pubDate,
            }
          : null,
      },
      candidateLifecycle: {
        workerStatus: getRuntimeRole() === "http" ? "external" : !candidateWorkerEnabled
          ? "disabled"
          : candidateLifecycleReady
            ? "ready"
            : "enabled",
        ready: candidateLifecycleReady,
        recovery: candidateRecoveryState,
        cleanup: candidateCleanupState,
        recoverableJobs: trailerCandidateRepository.listPending(1000).length,
        pendingCleanup: trailerCandidateRepository.listFileCleanup(1000).length,
        retentionPolicy:
          config.trailerCandidateRetentionDays === null
            ? "not_configured"
            : "configured",
      },
    });
  } catch (error) {
    next(error);
  }
});

app.use(
  "/docs",
  swaggerUi.serve,
  swaggerUi.setup(swaggerSpec, { explorer: true }),
);
app.get("/docs.json", (_req, res) => {
  res.json(swaggerSpec);
});

app.use("/v1/guild", guildRouter);
app.use("/v1/guild", guildAuthRouter);
app.use("/v1/guild", guildCommunityRouter);
app.use("/v1/guild", guildCatalogRouter);
app.use("/v1/guild", guildFilmRoomRouter);
app.use("/v1/guild", guildBirthdayRouter);
app.use("/v1/guild", guildGamesRouter);
app.use("/v1/guild", guildHealthRouter);
app.use("/v1/guild", guildManualQuestRouter);
app.use("/v1/guild", guildEventRouter);
app.use("/v1/guild", guildTavernRouter);
app.use("/v1/guild", guildNotificationRouter);
app.use("/v1/auth", authRouter);
app.use("/v1/assets", assetsRouter);
app.use("/v1/public/episodes", publicEpisodesRouter);
app.use("/v1/public", publicSiteRouter);
app.use("/v1/public/supporters", publicSupportersRouter);
app.use("/v1/episodes", episodesRouter);
app.use("/v1/feed", feedRouter);
app.use("/v1/metrics", metricsRouter);
app.use("/v1/meta-connection", metaConnectionRouter);

app.use(
  (
    error: unknown,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    if (error instanceof ZodError) {
      res
        .status(400)
        .json({ message: "Validation failed", issues: error.issues });
      return;
    }

    if (error instanceof GuildAuthError) {
      res.status(error.status).json({ code: error.code });
      return;
    }

    if (error instanceof Error) {
      const authConfigError =
        error.message.includes("GOOGLE_CLIENT_ID") ||
        error.message.includes("JWT_SECRET");
      res.status(authConfigError ? 500 : 400).json({ message: error.message });
      return;
    }

    res.status(500).json({ message: "Unexpected error" });
  },
);
