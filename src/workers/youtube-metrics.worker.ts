import { canAcquireWork, startPeriodicWorker } from "../runtime/lifecycle";
import { config } from "../config/env";
import { getYouTubeMetricsSnapshot } from "../services/youtube-metrics.service";

let activeRun: Promise<void> | null = null;

const runOnce = async (): Promise<void> => {
  if (!canAcquireWork()) return;
  if (activeRun) {
    return activeRun;
  }

  activeRun = (async () => {
    const snapshot = await getYouTubeMetricsSnapshot(1);
    const sample = snapshot.series[snapshot.series.length - 1];
    if (sample) {
      console.log(
        `YouTube metrics sample stored for ${sample.date}; views=${sample.views}; watchTime=${sample.estimatedMinutesWatched}; netSubscribers=${sample.subscribersGained - sample.subscribersLost}`
      );
    }
  })().finally(() => {
    activeRun = null;
  });

  return activeRun;
};

export const startYouTubeMetricsWorker = async (): Promise<() => Promise<void>> => {
  if (!config.youtube.enabled) {
    console.log("YouTube metrics worker disabled because YOUTUBE_METRICS_ENABLED is false");
    return async () => undefined;
  }

  if (config.youtube.sampleIntervalMs <= 0) {
    console.log("YouTube metrics worker disabled by YOUTUBE_METRICS_SAMPLE_INTERVAL_MS");
    return async () => undefined;
  }

  if (!config.youtube.clientId || !config.youtube.clientSecret || !config.youtube.refreshToken) {
    console.log("YouTube metrics worker disabled because YouTube credentials are missing");
    return async () => undefined;
  }

  const logWorkerError = (label: string, error: unknown): void => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`${label}: ${message}`);
  };

  return startPeriodicWorker("youtube-metrics", config.youtube.sampleIntervalMs, runOnce);
};
