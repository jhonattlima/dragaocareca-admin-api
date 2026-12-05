import { canAcquireWork, startPeriodicWorker } from "../runtime/lifecycle";
import { config } from "../config/env";
import {
  initializeYoutubeTrailerJobs,
  processNextYoutubeTrailerJob,
} from "../services/youtube-trailer-job.service";
import { createLiveYoutubeTrailerUploadProvider, type YoutubeTrailerUploadProvider } from "../services/youtube-trailer-upload.provider";

type WorkerRunOptions = {
  provider?: YoutubeTrailerUploadProvider;
  recoverInterrupted: boolean;
};

let activeRun: Promise<void> | null = null;
let recoveredAtStartup = false;

export const runYoutubeTrailerJobWorkerOnce = async ({
  provider = createLiveYoutubeTrailerUploadProvider(),
  recoverInterrupted,
}: WorkerRunOptions): Promise<void> => {
  if (recoverInterrupted) await initializeYoutubeTrailerJobs();
  if (!canAcquireWork()) return;
  await processNextYoutubeTrailerJob({ provider });
};

const runOnce = async (provider: YoutubeTrailerUploadProvider): Promise<void> => {
  if (!canAcquireWork()) return;
  if (activeRun) return activeRun;
  activeRun = (async () => {
    try {
      await runYoutubeTrailerJobWorkerOnce({ provider, recoverInterrupted: !recoveredAtStartup });
      recoveredAtStartup = true;
    } catch (_error) {
      console.error("YouTube trailer job worker failed");
    }
  })().finally(() => {
    activeRun = null;
  });
  return activeRun;
};

export const startYoutubeTrailerJobWorker = async (
  provider: YoutubeTrailerUploadProvider = createLiveYoutubeTrailerUploadProvider()
): Promise<() => Promise<void>> => {
  recoveredAtStartup = false;
  return startPeriodicWorker("youtube-trailer-job", config.youtube.trailerJob.processingPollIntervalMs, () => runOnce(provider));
};
