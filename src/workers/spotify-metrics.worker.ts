import { canAcquireWork, startPeriodicWorker } from "../runtime/lifecycle";
import { config } from "../config/env";
import { getSpotifyMetricsSnapshotSafe } from "../services/spotify-metrics.service";

const isSpotifyMetricsSnapshot = (
  value: Awaited<ReturnType<typeof getSpotifyMetricsSnapshotSafe>>
): value is Exclude<Awaited<ReturnType<typeof getSpotifyMetricsSnapshotSafe>>, { ok: false }> => {
  return !("ok" in value && value.ok === false);
};

let activeRun: Promise<void> | null = null;

const runOnce = async (logFailures = true): Promise<void> => {
  if (!canAcquireWork()) return;
  if (activeRun) {
    return activeRun;
  }

  activeRun = (async () => {
    const snapshot = await getSpotifyMetricsSnapshotSafe(1);
    if (!isSpotifyMetricsSnapshot(snapshot)) {
      if (logFailures && (snapshot.code === "disabled" || snapshot.code === "missing_credentials")) {
        console.warn("Spotify metrics worker startup skipped", snapshot.details ?? snapshot.message);
        return;
      }

      if (logFailures) {
        console.warn("Spotify metrics worker sample unavailable", snapshot.details ?? snapshot.message);
      }
      return;
    }

    const summary = snapshot.summary ?? null;
    const playsCurrent = summary?.plays?.current ?? null;
    const followersCurrent = summary?.followers?.current ?? null;
    console.log(
      `Spotify metrics sample stored for ${snapshot.range.currentEnd}; followers=${followersCurrent}; plays=${playsCurrent}`
    );
  })().finally(() => {
    activeRun = null;
  });

  return activeRun;
};

export const startSpotifyMetricsWorker = async (): Promise<() => Promise<void>> => {
  if (!config.spotify.enabled) {
    console.log("Spotify metrics worker disabled because SPOTIFY_METRICS_ENABLED is false");
    return async () => undefined;
  }

  if (config.spotify.sampleIntervalMs <= 0) {
    console.log("Spotify metrics worker disabled by SPOTIFY_METRICS_SAMPLE_INTERVAL_MS");
    return async () => undefined;
  }

  if (!config.spotify.podcastId || !config.spotify.clientId || !config.spotify.spDc || !config.spotify.spKey) {
    console.log("Spotify metrics worker disabled because Spotify credentials are missing");
    return async () => undefined;
  }

  return startPeriodicWorker("spotify-metrics", config.spotify.sampleIntervalMs, () => runOnce(true));
};
