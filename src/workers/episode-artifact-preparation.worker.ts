import { canAcquireWork, startPeriodicWorker } from "../runtime/lifecycle";
import {
  cleanupExpiredEpisodeArtifactPreparations,
  initializeEpisodeArtifactPreparations,
  processNextEpisodeArtifactPreparation,
} from "../services/episode-artifact-preparation.service";

const pollIntervalMs = 30 * 1000;

let activeRun: Promise<void> | null = null;
let recoveredAtStartup = false;

const runOnce = async (): Promise<void> => {
  if (!canAcquireWork()) return;
  if (activeRun) {
    return activeRun;
  }

  activeRun = (async () => {
    try {
      // D-05 through D-07: polling cleans completed TTL rows before taking the FIFO job.
      await cleanupExpiredEpisodeArtifactPreparations();
      await initializeEpisodeArtifactPreparations({ recoverInterrupted: !recoveredAtStartup });
      recoveredAtStartup = true;
      if (!canAcquireWork()) return;
      await processNextEpisodeArtifactPreparation();
    } catch (_error) {
      console.error("Episode artifact preparation worker failed");
    }
  })().finally(() => {
    activeRun = null;
  });

  return activeRun;
};

export const startEpisodeArtifactPreparationWorker = async (): Promise<() => Promise<void>> => {
  recoveredAtStartup = false;
  return startPeriodicWorker("episode-artifact-preparation", pollIntervalMs, runOnce);
};
