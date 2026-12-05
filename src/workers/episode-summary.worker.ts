import fs from "node:fs/promises";
import { config } from "../config/env";
import { episodeRepository } from "../database/repositories/episode.repository";
import { canAcquireWork, startPeriodicWorker } from "../runtime/lifecycle";
import { processQueuedEpisodeSummary } from "../services/episode-summary.service";

export const startEpisodeSummaryWorker = () => startPeriodicWorker("episode-summary", 30_000, async () => {
  const entries = await fs.readdir(config.media.episodesStagingDir, { withFileTypes: true })
    .catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return []; throw error; });
  const ids = new Set(episodeRepository.listAll().map((episode) => episode.episodeId));
  for (const entry of entries) {
    if (entry.isDirectory() && /^\d+$/.test(entry.name) && Number.isSafeInteger(Number(entry.name))) ids.add(Number(entry.name));
  }
  for (const episodeId of ids) {
    if (!canAcquireWork()) break;
    try { await processQueuedEpisodeSummary(episodeId); }
    catch (error) { console.error("Summary recovery failed", { episodeId, error }); }
  }
}, { backgroundInitialRun: true });
