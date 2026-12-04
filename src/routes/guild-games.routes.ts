import { Router } from "express";
import type { DatabaseSync } from "node:sqlite";
import { getDb } from "../database/sqlite";
import { config } from "../config/env";
import { episodeRepository } from "../database/repositories/episode.repository";
import { mapEpisodesToPublicCatalog } from "../services/public-episode-catalog.service";
import { guildMemberGuard, guildPrincipal } from "../guild/auth-middleware";
import { GuildAuthError } from "../guild/auth";
import {
  getGuildGame,
  moveGuildGame,
  GuildGameRuleError,
  playableGuildGames,
  type GuildGameEpisode,
} from "../guild/game-play";
const publishedEpisodes = () =>
  mapEpisodesToPublicCatalog(episodeRepository.listPublished(new Date()), {
    requestOrigin: new URL(config.feed.audioBase).origin,
  }).map((row) => ({
    id: row.episodeId,
    title: row.title,
    summary: row.summary,
    date: row.pubDate,
    guests: row.guests.map((guest) => guest.name),
    audio: row.audioUrl ?? "",
  }));
export function createGuildGamesRouter(
  database: () => DatabaseSync = getDb,
  corpus: () => GuildGameEpisode[] = publishedEpisodes,
) {
  const router = Router();
  router.use("/games", guildMemberGuard(database), (_req, res, next) => {
    res.setHeader("Cache-Control", "private, no-store");
    next();
  });
  const episodes = (key: string) =>
    (playableGuildGames as readonly string[]).includes(key) &&
    ["trivia", "quem-disse"].includes(key)
      ? corpus()
      : [];
  router.get("/games/:key", (req, res) =>
    res.json(
      getGuildGame(
        database(),
        guildPrincipal(res.locals),
        String(req.params.key),
        episodes(String(req.params.key)),
      ),
    ),
  );
  router.post("/games/:key", (req, res) =>
    res.json(
      moveGuildGame(
        database(),
        guildPrincipal(res.locals),
        String(req.params.key),
        req.body,
        episodes(String(req.params.key)),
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
      if (error instanceof GuildGameRuleError) {
        res
          .status(400)
          .json({ code: "invalid_game_move", message: error.message });
        return;
      }
      if (error instanceof GuildAuthError) {
        res.status(error.status).json({ code: error.code });
        return;
      }
      next(error);
    },
  );
  return router;
}
export const guildGamesRouter = createGuildGamesRouter();
