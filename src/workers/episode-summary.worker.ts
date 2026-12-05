import { episodeWorkspaceIds } from "../runtime/episode-workspaces";
import { canAcquireWork, startPeriodicWorker } from "../runtime/lifecycle";
import { processQueuedEpisodeSummary } from "../services/episode-summary.service";

export const startEpisodeSummaryWorker = () => startPeriodicWorker("episode-summary", 30_000, async () => {
  for (const episodeId of await episodeWorkspaceIds()) {
    if (!canAcquireWork()) break;
    try { await processQueuedEpisodeSummary(episodeId); }
    catch (error) { console.error("Summary recovery failed", { episodeId, error }); }
  }
}, { backgroundInitialRun: true });
