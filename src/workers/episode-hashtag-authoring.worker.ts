import { canAcquireWork, startPeriodicWorker } from "../runtime/lifecycle";
import { config } from "../config/env";
import { episodeRepository } from "../database/repositories/episode.repository";
import { recoverSuggestedTagsAuthoring } from "../services/episode-summary.service";

const pollIntervalMs = 30 * 1000;

let activeRun: Promise<void> | null = null;

export const runEpisodeHashtagAuthoringWorkerOnce = async (): Promise<void> => {
  for (const episode of episodeRepository.listAll()) {
    if (!canAcquireWork()) break;
    await recoverSuggestedTagsAuthoring(episode.episodeId);
  }
};

export const startEpisodeHashtagAuthoringWorker = async (): Promise<() => Promise<void>> => {
  if (!config.youtube.hashtagAuthoring.enabled) {
    console.info("Episode hashtag authoring worker disabled by YOUTUBE_HASHTAG_AUTHORING_ENABLED=false");
    return async () => undefined;
  }

  const runOnce = async (): Promise<void> => {
    if (!canAcquireWork()) return;
    if (activeRun) return activeRun;
    activeRun = runEpisodeHashtagAuthoringWorkerOnce()
      .catch((error: unknown) => {
        console.error("Episode hashtag authoring worker failed", error);
      })
      .finally(() => {
        activeRun = null;
      });
    return activeRun;
  };

  return startPeriodicWorker("episode-hashtag-authoring", pollIntervalMs, runOnce);
};
