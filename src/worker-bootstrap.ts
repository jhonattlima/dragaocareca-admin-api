import { startEpisodeSummaryWorker } from "./workers/episode-summary.worker";
import { canAcquireWork } from "./runtime/lifecycle";
import {
  beginCandidateLifecycleStartup,
  markCandidateCleanupFailed,
  markCandidateCleanupReady,
  markCandidateRecoveryFailed,
  markCandidateRecoveryReady,
} from "./runtime/candidate-lifecycle";
import { config } from "./config/env";
import { refreshCoverMosaicBackground, startCoverMosaicWorker } from "./services/cover-mosaic.service";
import { migrateEpisodeMediaLayout } from "./services/episode-media-layout.service";
import { startEpisodeTranscriptionWorker } from "./services/episode-transcription.service";
import { startEpisodeArtifactPreparationWorker } from "./workers/episode-artifact-preparation.worker";
import { startLaunchNotificationWorker } from "./workers/launch-notification.worker";
import { startSpotifyMetricsWorker } from "./workers/spotify-metrics.worker";
import { startYouTubeMetricsWorker } from "./workers/youtube-metrics.worker";
import { startYoutubeTrailerJobWorker } from "./workers/youtube-trailer-job.worker";
import { startTelegramBotWorker } from "./services/telegram-bot.worker";
import { startEpisodeHashtagAuthoringWorker } from "./workers/episode-hashtag-authoring.worker";
import { startEpisodePromotionWorker } from "./workers/episode-promotion.worker";
import { startSocialPublicationRetryWorker } from "./workers/social-publication-retry.worker";
import { startSpotifyEpisodeResolutionWorker } from "./workers/spotify-episode-resolution.worker";
import { startGuildNotificationWorker } from "./workers/guild-notification.worker";
import { startGuildXpAchievementWorker } from "./workers/guild-xp-achievements.worker";
import { recoverTrailerCandidateJobs, startTrailerCandidateWorker } from "./workers/trailer-candidate.worker";
import { cleanupTrailerCandidateFiles } from "./services/trailer-candidate-file-cleanup.service";
import { recoverTrailerPromotionJournals } from "./services/trailer-candidate-approval.service";

const backgroundWorkersDisabled =
  (process.env.DISABLE_BACKGROUND_WORKERS ?? "false").toLowerCase() === "true";
const metricsWorkersEnabled =
  (process.env.ENABLE_METRICS_WORKERS ?? "false").toLowerCase() === "true";
const telegramWorkersEnabled =
  (process.env.ENABLE_TELEGRAM_WORKERS ?? "false").toLowerCase() === "true";
const transcriptionWorkerEnabled =
  (process.env.ENABLE_TRANSCRIPTION_WORKER ?? "false").toLowerCase() === "true";
const hashtagAuthoringWorkerEnabled =
  (process.env.ENABLE_HASHTAG_AUTHORING_WORKER ?? "false").toLowerCase() === "true";
const youtubeTrailerJobWorkerEnabled =
  (process.env.ENABLE_YOUTUBE_TRAILER_JOB_WORKER ?? "false").toLowerCase() === "true";
const socialPublicationRetryWorkerEnabled =
  (process.env.ENABLE_SOCIAL_PUBLICATION_RETRY_WORKER ?? "false").toLowerCase() === "true";

export const startBackgroundWorkers = async (): Promise<void> => {
  beginCandidateLifecycleStartup();
  await migrateEpisodeMediaLayout().catch((error: unknown) => {
    console.warn("Episode media layout migration skipped", error instanceof Error ? error.message : String(error));
  });
  await recoverTrailerPromotionJournals();
  let candidateRecoveryReady = false;
  try {
    await recoverTrailerCandidateJobs();
    markCandidateRecoveryReady();
    candidateRecoveryReady = true;
  } catch {
    markCandidateRecoveryFailed();
    console.error("Trailer candidate startup recovery failed; candidate worker remains unavailable");
  }
  let candidateCleanupReady = false;
  try {
    await cleanupTrailerCandidateFiles();
    markCandidateCleanupReady();
    candidateCleanupReady = true;
  } catch {
    markCandidateCleanupFailed();
    console.error("Trailer candidate cleanup initialization failed; candidate worker remains unavailable");
  }
  await refreshCoverMosaicBackground().catch((error: unknown) => {
    console.warn("Cover mosaic background generation skipped", error instanceof Error ? error.message : String(error));
  });

  if (canAcquireWork()) await startCoverMosaicWorker();
  if (canAcquireWork()) await startEpisodeSummaryWorker();

  // Artifact jobs only prepare local episode files. Keep this worker available even when
  // integrations that depend on external credentials are intentionally disabled.
  if (canAcquireWork()) await startEpisodeArtifactPreparationWorker();
  if (config.trailerCandidateRenderEnabled && candidateRecoveryReady && candidateCleanupReady) {
    if (canAcquireWork()) await startTrailerCandidateWorker();
  } else if (config.trailerCandidateRenderEnabled) {
    console.error("Trailer candidate worker remains disabled because startup lifecycle checks did not pass");
  }
  if (!backgroundWorkersDisabled || hashtagAuthoringWorkerEnabled) {
    if (canAcquireWork()) await startEpisodeHashtagAuthoringWorker();
  }

  if (config.youtube.trailerJob.enabled && (!backgroundWorkersDisabled || youtubeTrailerJobWorkerEnabled)) {
    if (canAcquireWork()) await startYoutubeTrailerJobWorker();
  } else if (config.youtube.trailerJob.enabled) {
    console.info("YouTube trailer job worker disabled by DISABLE_BACKGROUND_WORKERS=true");
  }

  // Promotion delivery is API-owned and must remain independently runnable when
  // legacy external workers are disabled to avoid a second Telegram poller.
  if (config.promotion.activeOwner === "promotion") {
    if (canAcquireWork()) await startEpisodePromotionWorker();
  }

  // Feed-launch delivery is an internal API-to-bot handoff. It must remain
  // available even when external API-owned workers are disabled.
  if (config.promotion.legacyLaunchEnabled) {
    if (canAcquireWork()) await startLaunchNotificationWorker();
  }
  if (canAcquireWork()) await startGuildNotificationWorker();
  if (canAcquireWork()) await startGuildXpAchievementWorker();
  if (!backgroundWorkersDisabled || socialPublicationRetryWorkerEnabled) {
    if (canAcquireWork()) await startSocialPublicationRetryWorker();
  }
  if (!backgroundWorkersDisabled) {
    if (canAcquireWork()) await startSpotifyEpisodeResolutionWorker();
  }

  if (backgroundWorkersDisabled) {
    console.info("External background workers disabled by DISABLE_BACKGROUND_WORKERS=true");

    if (metricsWorkersEnabled) {
      console.info("Metrics workers enabled explicitly while other external workers remain disabled");
      if (canAcquireWork()) await startSpotifyMetricsWorker();
      if (canAcquireWork()) await startYouTubeMetricsWorker();
    }

    if (telegramWorkersEnabled) {
      console.info("Telegram workers enabled explicitly while other external workers remain disabled");
      if (canAcquireWork()) await startTelegramBotWorker();
    }

    if (transcriptionWorkerEnabled) {
      console.info("Transcription worker enabled explicitly while other external workers remain disabled");
      if (canAcquireWork()) await startEpisodeTranscriptionWorker();
    }
  } else {
    if (canAcquireWork()) await startEpisodeTranscriptionWorker();
    if (canAcquireWork()) await startSpotifyMetricsWorker();
    if (canAcquireWork()) await startYouTubeMetricsWorker();
    // The standalone dona-sonja bot owns Telegram long polling in production.
    // Do not start a second getUpdates consumer unless explicitly enabled;
    // two consumers with the same token cause Telegram 409 conflicts and can
    // prevent supporter-group launch notifications from being delivered.
    if (telegramWorkersEnabled) {
      if (canAcquireWork()) await startTelegramBotWorker();
    }
  }

};
