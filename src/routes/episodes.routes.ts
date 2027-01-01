import fs from "node:fs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import path from "node:path";
import multer from "multer";
import { Router, type Request, type RequestHandler } from "express";
import { z } from "zod";
import { config } from "../config/env";
import { episodeCreateSchema, episodeSchema } from "../schemas/episode";
import { requireAuth } from "../middleware/auth.middleware";
import { queueLaunchNotification } from "../services/launch-notification.service";
import { saveEpisodeAndQueuePromotion } from "../services/episode-promotion-save.service";
import { queueCoverMosaicRefresh as persistCoverMosaicRefresh } from "../services/cover-mosaic.service";
import { episodeRepository } from "../database/repositories/episode.repository";
import { youtubeTrailerJobRepository } from "../database/repositories/youtube-trailer-job.repository";
import {
  abortDraftEpisodeTranscription,
  clearEpisodeTranscription,
  getEpisodeTranscriptionStatus,
  queueEpisodeTranscription,
  queueDraftEpisodeTranscription,
  syncDraftEpisodeTranscription,
} from "../services/episode-transcription.service";
import { getEpisodeDraftSummary } from "../services/episode-summary.service";
import { createYouTubeHashtagSearchService } from "../services/youtube-hashtag-search.service";
import {
  EpisodeArtifactSelectorValidationError,
  parseEpisodeArtifactSelectors,
  preflightEpisodeArtifactDownloads,
} from "../services/episode-artifact-download.service";
import {
  getEpisodeArtifactPreparationStatus,
  getValidatedEpisodeArtifactPreparationDownload,
  prepareEpisodeArtifactArchive,
} from "../services/episode-artifact-preparation.service";
import {
  getEpisodeMediaBackupPath,
  findExistingEpisodeMediaPath,
  getEpisodeMediaFinalPath,
  getEpisodeMediaRelativePath,
  getEpisodeMediaStagingDirectory,
  getEpisodeMediaStagingPath,
  getEpisodeVideoFinalPath,
  getEpisodeVideoRelativePath,
  getEpisodeVideoStagingPath,
} from "../services/episode-media-layout.service";
import { replaceEpisodeTrailerVideo } from "../services/episode-trailer-video.service";
import { checkTrailerVideoDraft, cleanupExpiredTrailerVideoDrafts, consumeTrailerVideoDraft, reserveTrailerVideoDraft, restoreTrailerVideoDraftForRetry } from "../services/episode-draft-reservation.service";
import { assertPrivateTrailerCandidateRoot, createTrailerCandidateWithTranscript, enqueueTrailerCandidate, getCurrentTrailerCandidateReviewStatus, getTrailerCandidateReviewStatus, getValidatedTrailerCandidatePreviewOutput, retryTrailerCandidateGeneration, StaleTrailerCandidateSourceError } from "../services/trailer-candidate.service";
import { decideTrailerCandidate } from "../services/trailer-candidate-approval.service";
import { confirmManualTrailerRetirement, getTrailerReplacementStatus } from "../services/publication-retirement.service";
import { cleanupTrailerCandidateFiles, cleanupUnusedTrailerCandidatesAfterEpisodeSave } from "../services/trailer-candidate-file-cleanup.service";
import {
  createYoutubeTrailerJob,
  cleanupYoutubeTrailerVideos,
  getCurrentYoutubeTrailerJob,
  getYoutubeTrailerJob,
  retryYoutubeTrailerJob,
  requestYoutubeTrailerJobCancellation,
  toYoutubeTrailerJobStatusDto,
} from "../services/youtube-trailer-job.service";
import { assembleYoutubeTrailerTitle, publishYoutubeTrailer } from "../services/youtube-trailer-publication.service";
import { extractEpisodeAudioMetadata } from "../services/episode-audio-metadata.service";
import { withEpisodeAudioTags } from "../services/episode-audio-tags.service";
import { buildCanonicalEpisodeTitle } from "../services/episode-title.service";
import { episodeSourceMutationLockMiddleware, withEpisodeSourceMutationLock } from "../services/episode-source-mutation-lock.service";
import type { EpisodeTrailerVideoUploadResponse } from "../schemas/episode-draft-state";

export const episodesRouter = Router();

const queueCoverMosaicRefresh = (): void => {
  try { persistCoverMosaicRefresh(); }
  catch (error) { console.warn("Cover mosaic refresh queue unavailable", error instanceof Error ? error.message : String(error)); }
};

const logArtifactPreparation = (details: {
  event: "queued" | "cache-hit" | "downloaded" | "not-ready" | "expired" | "not-found";
  episodeId: number;
  selectors: string[];
}): void => {
  console.info("Episode artifact preparation", details);
};

const noStoreArtifactPreparation: RequestHandler = (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
};

const noStoreYoutubeTrailerJobs: RequestHandler = (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
};

const noStoreHashtagAuthoring: RequestHandler = (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
};

const noStoreTrailerReplacement: RequestHandler = (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
};

const noStoreTrailerCandidateReview: RequestHandler = (_req, res, next) => {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
};

type TrailerPreviewGrant = { episodeId: number; candidateId: string; outputSha256: string; expiresAt: number };
const trailerPreviewGrants = new Map<string, TrailerPreviewGrant>();
const TRAILER_PREVIEW_GRANT_TTL_MS = 5 * 60 * 1000;
const TRAILER_PREVIEW_GRANT_LIMIT = 5000;
const trailerPreviewGrantBodySchema = z.object({}).strict();
const trailerCandidateGenerationSchema = z.object({
  transcriptText: z.string().max(50_000),
  expectedSourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
  includeTimedCaptions: z.boolean().optional(),
}).strict();
const trailerCandidateRetrySchema = z.object({
  expectedSourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
}).strict();

export const redactTrailerPreviewGrantFromUrl = (rawUrl: string): string =>
  rawUrl.replace(/([?&]grant=)[^&]*/giu, "$1[REDACTED]");

const pruneTrailerPreviewGrants = (now = Date.now()): void => {
  for (const [token, grant] of trailerPreviewGrants) {
    if (grant.expiresAt <= now) trailerPreviewGrants.delete(token);
  }
};

const parseSingleByteRange = (header: string | undefined, size: number): { start: number; end: number } | null | "invalid" => {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/iu.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return "invalid";
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return "invalid";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(match[1]);
  const requestedEnd = match[2] ? Number(match[2]) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(requestedEnd) || start < 0 || requestedEnd < start || start >= size) return "invalid";
  return { start, end: Math.min(requestedEnd, size - 1) };
};

const hashOpenedFile = async (handle: fs.promises.FileHandle): Promise<{ sha256: string; bytes: number }> => {
  const hash = createHash("sha256");
  let bytes = 0;
  const stream = handle.createReadStream({ autoClose: false });
  for await (const chunk of stream) {
    const buffer = chunk as Buffer;
    bytes += buffer.length;
    hash.update(buffer);
  }
  return { sha256: hash.digest("hex"), bytes };
};

const manualHashtagLookupSchema = z.object({ tag: z.string().min(1).max(100) }).strict();
const hashtagSearchService = createYouTubeHashtagSearchService();

const artifactJobRequestSchema = z.object({
  artifacts: z.array(z.enum(["episode", "trailer", "trailer-video", "episode-video", "transcript", "image", "image-low"])).min(1).optional(),
}).strict().optional();

const youtubeTrailerJobStartSchema = z.object({
  title: z.string().trim().min(1).max(100).optional(),
  summary: z.string().trim().max(5000).optional(),
  hashtags: z.array(z.string().trim().regex(/^#[\p{L}\p{N}_-]+$/u)).max(3).optional(),
  draftId: z.uuid().optional(),
}).strict().optional();
const youtubeTrailerJobControlSchema = z.object({}).strict().optional();
const youtubeTrailerJobIdSchema = z.uuid();
const youtubeTrailerPublicationSchema = z.object({
  title: z.string().trim().min(1).max(100),
  hashtags: z.array(z.string().trim().regex(/^#[\p{L}\p{N}_-]+$/u)).max(3),
}).strict();

const trailerCandidateDecisionSchema = z.object({
  decision: z.enum(["approve", "reject"]),
  expectedSourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  expectedVersion: z.number().int().positive(),
}).strict();
const youtubeTrailerCommitSchema = z.object({
  jobId: z.uuid().optional(),
  title: z.string().trim().min(1).max(100),
  hashtags: z.array(z.string().trim().regex(/^#[\p{L}\p{N}_-]+$/u)).max(3),
}).strict();

// D-01/D-02/D-03/D-08/D-09/D-10/D-11: the route boundary owns auth, canonical
// selector validation, preflight availability, opaque job lookup, and safe delivery.

for (const directory of [config.media.episodesDir, config.media.episodesStagingDir, config.media.backupEpisodesDir]) {
  fs.mkdirSync(directory, { recursive: true });
}

type UploadKind = "audio" | "trailer" | "cover" | "coverLow" | "trailerVideo";

type UploadSpec = {
  kind: UploadKind;
  field: "fileName" | "trailerFileName" | "coverFileName" | "coverLowFileName" | "trailerVideoFileName";
  buildStagingDirectory: (episodeId: number) => string;
  buildFileName: (episodeId: number) => string;
  buildStagingFileName: (episodeId: number) => string;
  allowedExtensions: string[];
  allowedMimeTypes: string[];
  maxBytes: number;
};

const uploadSpecs: Record<Exclude<UploadKind, "trailerVideo">, UploadSpec> = {
  audio: {
    kind: "audio",
    field: "fileName",
    buildFileName: (episodeId) => getEpisodeMediaRelativePath(episodeId, "audio"),
    buildStagingDirectory: (episodeId) => getEpisodeMediaStagingDirectory(episodeId),
    buildStagingFileName: () => "audio.mp3",
    allowedExtensions: [".mp3"],
    allowedMimeTypes: ["audio/mpeg", "audio/mp3", "audio/x-mpeg"],
    maxBytes: 500 * 1024 * 1024,
  },
  trailer: {
    kind: "trailer",
    field: "trailerFileName",
    buildFileName: (episodeId) => getEpisodeMediaRelativePath(episodeId, "trailer"),
    buildStagingDirectory: (episodeId) => getEpisodeMediaStagingDirectory(episodeId),
    buildStagingFileName: () => "trailer.mp3",
    allowedExtensions: [".mp3"],
    allowedMimeTypes: ["audio/mpeg", "audio/mp3", "audio/x-mpeg"],
    maxBytes: 250 * 1024 * 1024,
  },
  cover: {
    kind: "cover",
    field: "coverFileName",
    buildFileName: (episodeId) => getEpisodeMediaRelativePath(episodeId, "cover"),
    buildStagingDirectory: (episodeId) => getEpisodeMediaStagingDirectory(episodeId),
    buildStagingFileName: () => "cover.jpeg",
    allowedExtensions: [".jpg", ".jpeg"],
    allowedMimeTypes: ["image/jpeg", "image/jpg"],
    maxBytes: 20 * 1024 * 1024,
  },
  coverLow: {
    kind: "coverLow",
    field: "coverLowFileName",
    buildFileName: (episodeId) => getEpisodeMediaRelativePath(episodeId, "coverLow"),
    buildStagingDirectory: (episodeId) => getEpisodeMediaStagingDirectory(episodeId),
    // Keep this aligned with getEpisodeMediaStagingPath(). A mismatch causes
    // promoteStagedMedia() to skip the uploaded WebP during episode save.
    buildStagingFileName: () => "cover_low.webp",
    allowedExtensions: [".webp"],
    allowedMimeTypes: ["image/webp"],
    maxBytes: 10 * 1024 * 1024,
  },
};

const trailerVideoUploadSpec: UploadSpec = {
  kind: "trailerVideo",
  field: "trailerVideoFileName",
  buildFileName: (episodeId) => getEpisodeMediaRelativePath(episodeId, "trailerVideo"),
  buildStagingDirectory: (episodeId) => getEpisodeMediaStagingDirectory(episodeId),
  buildStagingFileName: () => "trailer.mp4",
  allowedExtensions: [".mp4"],
  allowedMimeTypes: ["video/mp4", "application/mp4"],
  maxBytes: config.media.trailerVideoMaxBytes,
};

const trailerVideoDraftId = (req: Request): string | undefined => {
  const value = req.headers["x-episode-draft-id"];
  return Array.isArray(value) ? value[0] : value;
};

const isNewEpisodeOperation = (req: Request): boolean => req.headers["x-episode-operation"] === "create";

const moveFile = async (sourcePath: string, targetPath: string): Promise<void> => {
  await fs.promises.rm(targetPath, { force: true }).catch(() => undefined);
  await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });

  try {
    await fs.promises.rename(sourcePath, targetPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EXDEV") {
      await fs.promises.copyFile(sourcePath, targetPath);
      await fs.promises.unlink(sourcePath).catch(() => undefined);
      return;
    }
    throw error;
  }
};

const findExistingFile = async (paths: string[]): Promise<string | null> => {
  for (const candidate of paths) {
    const exists = await fs.promises
      .access(candidate)
      .then(() => true)
      .catch(() => false);
    if (exists) {
      return candidate;
    }
  }

  return null;
};

const moveExistingFileToBackup = async (primaryPath: string, stagingPath: string, backupPath: string): Promise<boolean> => {
  const existingPath = await findExistingFile([primaryPath, stagingPath]);
  if (!existingPath) {
    return false;
  }

  await moveFile(existingPath, backupPath);
  return true;
};

const buildUploader = (spec: UploadSpec) =>
  multer({
    storage: multer.diskStorage({
      destination: (req, _file, callback) => {
        const episodeId = Number(req.params.episodeId);
        const stagingDirectory =
          Number.isInteger(episodeId) && episodeId > 0
            ? spec.buildStagingDirectory(episodeId)
            : config.media.episodesStagingDir;
        fs.mkdirSync(stagingDirectory, { recursive: true });
        callback(null, stagingDirectory);
      },
      filename: (req, _file, callback) => {
        const episodeId = Number(req.params.episodeId);
        const fileName =
          Number.isInteger(episodeId) && episodeId > 0
            ? spec.buildStagingFileName(episodeId)
            : _file.originalname;
        callback(null, fileName);
      },
    }),
    limits: {
      fileSize: spec.maxBytes,
    },
    fileFilter: (_req, file, callback) => {
      const extension = path.extname(file.originalname).toLowerCase();
      const mimetype = file.mimetype.toLowerCase();
      const extensionAllowed = spec.allowedExtensions.includes(extension);
      const mimeAllowed = spec.allowedMimeTypes.includes(mimetype);

      if (!extensionAllowed || !mimeAllowed) {
        callback(
          new Error(
            `Invalid file type for ${spec.kind}. Allowed extensions: ${spec.allowedExtensions.join(", ")}`
          )
        );
        return;
      }

      callback(null, true);
    },
  }).single("file");

const makeUploadRoute = (pathSuffix: string, spec: UploadSpec) => {
  const upload = buildUploader(spec);

  episodesRouter.post(`/:episodeId/${pathSuffix}`, requireAuth, episodeSourceMutationLockMiddleware, (req, res, next) => {
    const episodeId = Number(req.params.episodeId);
    if (!Number.isInteger(episodeId) || episodeId <= 0) {
      res.status(400).json({ message: "Invalid episodeId" });
      return;
    }
    const existingEpisode = episodeRepository.findByEpisodeId(episodeId);
    if (isNewEpisodeOperation(req) && existingEpisode && !existingEpisode.isDraft) {
      res.status(409).json({
        message: "This internal episode ID was already saved. Reload the form so a new ID can be assigned before uploading.",
      });
      return;
    }
    const reserveNewEpisode = async (): Promise<void> => {
      const episode = episodeRepository.findByEpisodeId(episodeId);
      if (!episode || episode.isDraft) await reserveTrailerVideoDraft(episodeId, req.user?.email ?? "");
    };
    void reserveNewEpisode().then(() => upload(req, res, async (error) => {
      if (error) {
        next(error);
        return;
      }

      const file = req.file;

      try {
        if (!file) {
          res.status(400).json({ message: "File upload is required" });
          return;
        }

        const fileName = spec.buildFileName(episodeId);
        const currentEpisode = episodeRepository.findByEpisodeId(episodeId);
        const audioMetadata = spec.kind === "audio"
          ? await extractEpisodeAudioMetadata(file.path)
          : null;
        console.info(`[episodes] upload ${spec.kind} episode=${episodeId} current=${Boolean(currentEpisode)}`);
        const isDraftEpisode = !currentEpisode || currentEpisode.isDraft;
        if (isDraftEpisode) {
          if (spec.kind === "audio") {
            await abortDraftEpisodeTranscription(episodeId);
            const draftState = await queueDraftEpisodeTranscription(episodeId);
            console.info(
              `[transcription] draft queued episode=${episodeId} version=${draftState.version} status=${draftState.status}`
            );
            const transcriptionMessage =
              draftState.status === "error"
                ? `Audio staged, but transcription could not start: ${draftState.error ?? "unknown error"}`
                : "Audio staged and transcription started.";
            res.json({
              episodeId,
              [spec.field]: fileName,
              duration: audioMetadata?.duration,
              bytes: audioMetadata?.bytes,
              transcriptStatus: draftState.status,
              transcriptUpdatedAt: new Date().toISOString(),
              transcriptStartedAt: draftState.progress !== null && draftState.status === "processing" ? new Date().toISOString() : undefined,
              transcriptProgress: draftState.progress ?? (draftState.status === "done" ? 100 : 0),
              transcriptError: draftState.error ?? undefined,
              message: transcriptionMessage,
            });
            return;
          }

          const enqueue = spec.kind === "cover" || spec.kind === "trailer"
            ? await enqueueCandidateAfterUpload(spec.kind, episodeId, req.user?.email ?? "")
            : null;

          if (enqueue?.status === "failed") {
            res.status(503).json({
              episodeId,
              [spec.field]: fileName,
              message: "Media was stored, but trailer generation could not be queued. The staged files are retained; after correcting the issue, re-upload the cover or trailer to retry.",
              trailerCandidateEnqueue: { status: "failed", code: "trailer_candidate_enqueue_failed", retryable: true, mediaStored: true },
            });
            return;
          }

          res.json({
            episodeId,
            [spec.field]: fileName,
            message: "File staged.",
            ...(enqueue ? { trailerCandidateEnqueue: { status: enqueue.status }, ...(enqueue.status === "queued" ? { trailerCandidate: enqueue.candidate } : {}) } : {}),
          });
          return;
        }

        const updated = episodeRepository.updateMedia(episodeId, {
          [spec.field]: fileName,
          ...(audioMetadata ? { duration: audioMetadata.duration, bytes: audioMetadata.bytes } : {}),
        });

        if (spec.kind === "audio") {
          await clearEpisodeTranscription(episodeId);
          const draftState = await queueDraftEpisodeTranscription(episodeId);
          console.info(
            `[transcription] queued episode=${episodeId} version=${draftState.version} status=${draftState.status} at=${new Date().toISOString()}`
          );
          const refreshed = episodeRepository.findByEpisodeId(episodeId);
          res.json({
            ...(refreshed ?? updated ?? currentEpisode),
            [spec.field]: fileName,
            transcriptStatus: draftState.status,
            transcriptUpdatedAt: new Date().toISOString(),
            transcriptStartedAt: draftState.status === "processing" ? new Date().toISOString() : undefined,
            transcriptProgress: draftState.progress ?? (draftState.status === "done" ? 100 : 0),
            transcriptError: draftState.error ?? undefined,
            message:
              draftState.status === "error"
                ? `Audio staged, but transcription could not start: ${draftState.error ?? "unknown error"}`
                : "Audio staged and transcription started.",
          });
          return;
        }
        const refreshed = episodeRepository.findByEpisodeId(episodeId);
        const enqueue = spec.kind === "cover" || spec.kind === "trailer"
          ? await enqueueCandidateAfterUpload(spec.kind, episodeId, req.user?.email ?? "")
          : null;
        if (enqueue?.status === "failed") {
          res.status(503).json({
            episodeId,
            [spec.field]: fileName,
            message: "Media was stored, but trailer generation could not be queued. The staged files are retained; after correcting the issue, re-upload the cover or trailer to retry.",
            trailerCandidateEnqueue: { status: "failed", code: "trailer_candidate_enqueue_failed", retryable: true, mediaStored: true },
          });
          return;
        }
        res.json({
          ...(refreshed ?? updated ?? currentEpisode),
          [spec.field]: fileName,
          message: "File staged.",
          ...(enqueue ? { trailerCandidateEnqueue: { status: enqueue.status }, ...(enqueue.status === "queued" ? { trailerCandidate: enqueue.candidate } : {}) } : {}),
        });
      } catch (error) {
        if (file) {
          await fs.promises.unlink(file.path).catch(() => undefined);
        }
        next(error);
      }
    })).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "Episode upload could not be authorized";
      if (message === "Episode already exists" || message === "Episode draft is already reserved") {
        res.status(409).json({ message });
        return;
      }
      next(error);
    });
  });
};

const enqueueCandidateAfterUpload = async (kind: "cover" | "trailer", episodeId: number, ownerEmail: string) => {
  try {
    const result = await enqueueTrailerCandidate(episodeId, ownerEmail);
    return result.waitingForInput
      ? { status: "waiting_for_input" as const }
      : { status: "queued" as const, candidate: result.candidate };
  } catch (error) {
    console.warn(`[trailer-candidate] enqueue failed after ${kind} upload episode=${episodeId}`, error instanceof Error ? error.message : String(error));
    return { status: "failed" as const };
  }
};

const makeDeleteRoute = (pathSuffix: string, spec: UploadSpec) => {
  episodesRouter.delete(`/:episodeId/${pathSuffix}`, requireAuth, episodeSourceMutationLockMiddleware, async (req, res, next) => {
    try {
      const episodeId = Number(req.params.episodeId);
      if (!Number.isInteger(episodeId) || episodeId <= 0) {
        res.status(400).json({ message: "Invalid episodeId" });
        return;
      }

      const currentEpisode = episodeRepository.findByEpisodeId(episodeId);
      const backupPath = getEpisodeMediaBackupPath(episodeId, spec.kind);

      const existingPath = await findExistingEpisodeMediaPath(
        episodeId,
        spec.kind as "audio" | "trailer" | "cover" | "coverLow",
        (currentEpisode as any)?.[spec.field] ?? null
      );

      if (!currentEpisode && !existingPath) {
        res.status(404).json({ message: "Episode not found" });
        return;
      }

      const movedToBackup = existingPath ? (await moveFile(existingPath, backupPath), true) : false;

      if (!currentEpisode) {
        if (spec.kind === "audio" && movedToBackup) {
          await clearEpisodeTranscription(episodeId);
        }
        res.json({ episodeId, [spec.field]: movedToBackup ? "" : undefined });
        return;
      }

      const updated = episodeRepository.updateMedia(episodeId, {
        [spec.field]: null,
      });
      if (!updated) {
        res.status(404).json({ message: "Episode not found" });
        return;
      }

      if (spec.kind === "audio") {
        await clearEpisodeTranscription(episodeId);
      }
      queueCoverMosaicRefresh();
      res.json(updated);
    } catch (error) {
      next(error);
    }
  });
};

const promoteStagedMedia = async (episodeId: number) => {
  const updates: Partial<Record<"fileName" | "trailerFileName" | "trailerVideoFileName" | "episodeVideoFileName" | "coverFileName" | "coverLowFileName", string>> & { episodeVideoBytes?: number } = {};

  for (const spec of Object.values(uploadSpecs)) {
    const fileName = spec.buildFileName(episodeId);
    const stagingPath = getEpisodeMediaStagingPath(episodeId, spec.kind);
    // Older WebP uploads used cover.webp in staging while the finalization
    // contract uses cover_low.webp. Recover those already-staged files once.
    const legacyStagingPath = spec.kind === "coverLow"
      ? path.join(getEpisodeMediaStagingDirectory(episodeId), "cover.webp")
      : null;
    const finalPath = getEpisodeMediaFinalPath(episodeId, spec.kind);
    const stagedExists = await fs.promises
      .access(stagingPath)
      .then(() => true)
      .catch(() => false);
    const actualStagingPath = stagedExists
      ? stagingPath
      : legacyStagingPath && await fs.promises.access(legacyStagingPath).then(() => true).catch(() => false)
        ? legacyStagingPath
        : null;

    if (!actualStagingPath) {
      continue;
    }

    await moveFile(actualStagingPath, finalPath);
    updates[spec.field] = fileName;
  }

  const episodeVideoStagingPath = getEpisodeVideoStagingPath(episodeId);
  const episodeVideoStaged = await fs.promises.stat(episodeVideoStagingPath).catch(() => null);
  if (episodeVideoStaged?.isFile() && episodeVideoStaged.size > 0) {
    if (!(await isMp4File(episodeVideoStagingPath))) {
      throw new Error("Staged episode video is not a valid MP4 container");
    }
    const fileName = `episode-video-${randomUUID()}.mp4`;
    const finalPath = getEpisodeVideoFinalPath(episodeId, fileName);
    await fs.promises.mkdir(path.dirname(finalPath), { recursive: true });
    await fs.promises.copyFile(episodeVideoStagingPath, finalPath, fs.constants.COPYFILE_EXCL);
    updates.episodeVideoFileName = getEpisodeVideoRelativePath(episodeId, fileName);
    updates.episodeVideoBytes = episodeVideoStaged.size;
  }

  return updates;
};

const removeStoredEpisodeVideo = async (episodeId: number, relativePath: string | null | undefined): Promise<void> => {
  if (!relativePath) return;
  const root = path.resolve(config.media.storageRoot);
  const filePath = path.resolve(root, relativePath);
  if (!filePath.startsWith(`${root}${path.sep}`)) return;
  await fs.promises.rm(filePath, { force: true });
};

const finishEpisodeVideoReplacement = async (
  episodeId: number,
  mediaUpdates: Awaited<ReturnType<typeof promoteStagedMedia>>,
  previousFileName: string | null | undefined,
): Promise<void> => {
  const nextFileName = mediaUpdates.episodeVideoFileName;
  if (!nextFileName) return;
  await fs.promises.rm(getEpisodeVideoStagingPath(episodeId), { force: true }).catch((error) => {
    console.warn("Saved episode video staging file could not be removed", error instanceof Error ? error.message : String(error));
  });
  if (previousFileName && previousFileName !== nextFileName) {
    await removeStoredEpisodeVideo(episodeId, previousFileName).catch((error) => {
      console.warn("Replaced episode video could not be retired", error instanceof Error ? error.message : String(error));
    });
  }
};

makeUploadRoute("audio", uploadSpecs.audio);
makeUploadRoute("trailer", uploadSpecs.trailer);
makeUploadRoute("cover", uploadSpecs.cover);
makeUploadRoute("cover-webp", uploadSpecs.coverLow);

const trailerVideoUpload = buildUploader(trailerVideoUploadSpec);

const episodeVideoUpload = multer({
  storage: multer.diskStorage({
    destination: (req, _file, callback) => {
      const episodeId = Number(req.params.episodeId);
      const directory = Number.isInteger(episodeId) && episodeId > 0
        ? getEpisodeMediaStagingDirectory(episodeId)
        : config.media.episodesStagingDir;
      fs.mkdirSync(directory, { recursive: true });
      callback(null, directory);
    },
    filename: (_req, _file, callback) => callback(null, `episode-video-${randomUUID()}.upload`),
  }),
  limits: { fileSize: config.media.episodeVideoMaxBytes },
  fileFilter: (_req, file, callback) => {
    const valid = path.extname(file.originalname).toLowerCase() === ".mp4" &&
      ["video/mp4", "application/mp4"].includes(file.mimetype.toLowerCase());
    callback(null, valid);
  },
}).single("file");

const isMp4File = async (filePath: string): Promise<boolean> => {
  const handle = await fs.promises.open(filePath, "r");
  try {
    const header = Buffer.alloc(12);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    return bytesRead === header.length && header.toString("ascii", 4, 8) === "ftyp";
  } finally {
    await handle.close();
  }
};

episodesRouter.post("/:episodeId/episode-video", requireAuth, episodeSourceMutationLockMiddleware, (req, res, next) => {
  const episodeId = Number(req.params.episodeId);
  if (!Number.isInteger(episodeId) || episodeId <= 0) {
    res.status(400).json({ message: "Invalid episodeId" });
    return;
  }
  const currentEpisode = episodeRepository.findByEpisodeId(episodeId);
  if (isNewEpisodeOperation(req) && currentEpisode && !currentEpisode.isDraft) {
    res.status(409).json({ message: "This internal episode ID was already saved. Reload the form so a new ID can be assigned before uploading." });
    return;
  }
  const draftId = trailerVideoDraftId(req);
  if (!currentEpisode || currentEpisode.isDraft || draftId) {
    const checked = checkTrailerVideoDraft(draftId, episodeId, req.user?.email ?? "", { allowStaged: true });
    if (!checked.ok) {
      res.status(checked.status).json({ message: checked.message });
      return;
    }
  }

  episodeVideoUpload(req, res, async (error) => {
    if (error) {
      const stagingDirectory = getEpisodeMediaStagingDirectory(episodeId);
      const leftovers = await fs.promises.readdir(stagingDirectory).catch(() => [] as string[]);
      await Promise.all(leftovers.filter((name) => /^episode-video-[a-f0-9-]+\.upload$/iu.test(name))
        .map((name) => fs.promises.rm(path.join(stagingDirectory, name), { force: true }).catch(() => undefined)));
      if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") {
        res.status(413).json({ message: `Episode video exceeds the ${config.media.episodeVideoMaxBytes} byte upload limit.` });
        return;
      }
      res.status(400).json({ message: error instanceof Error ? error.message : "Episode video upload failed" });
      return;
    }
    const file = req.file;
    try {
      if (!file) {
        res.status(400).json({ message: "An MP4 file upload is required." });
        return;
      }
      if (!(await isMp4File(file.path))) {
        await fs.promises.rm(file.path, { force: true });
        res.status(400).json({ message: "Uploaded file does not contain a valid MP4 container." });
        return;
      }
      if (!currentEpisode || currentEpisode.isDraft) {
        const checked = checkTrailerVideoDraft(draftId, episodeId, req.user?.email ?? "", { allowStaged: true });
        if (!checked.ok) {
          await fs.promises.rm(file.path, { force: true });
          res.status(checked.status).json({ message: checked.message });
          return;
        }
        episodeRepository.updateTrailerVideoDraftState(checked.reservation.draftId, "staged");
      }
      await fs.promises.rename(file.path, getEpisodeVideoStagingPath(episodeId));
      res.json({
        episodeId,
        state: "staged",
        episodeVideoFileName: currentEpisode?.episodeVideoFileName ?? null,
        bytes: file.size,
        message: "Episode video staged. Save the episode to publish it in the feed.",
      });
    } catch (caught) {
      if (file) await fs.promises.rm(file.path, { force: true }).catch(() => undefined);
      next(caught);
    }
  });
});

episodesRouter.delete("/:episodeId/episode-video/staging", requireAuth, episodeSourceMutationLockMiddleware, async (req, res, next) => {
  try {
    const episodeId = Number(req.params.episodeId);
    if (!Number.isInteger(episodeId) || episodeId <= 0) {
      res.status(400).json({ message: "Invalid episodeId" });
      return;
    }
    const currentEpisode = episodeRepository.findByEpisodeId(episodeId);
    const draftId = trailerVideoDraftId(req);
    if (!currentEpisode || currentEpisode.isDraft) {
      const checked = checkTrailerVideoDraft(draftId, episodeId, req.user?.email ?? "", { allowStaged: true });
      if (!checked.ok) {
        res.status(checked.status).json({ message: checked.message });
        return;
      }
    } else if (draftId) {
      const checked = checkTrailerVideoDraft(draftId, episodeId, req.user?.email ?? "", { allowStaged: true });
      if (!checked.ok) {
        res.status(checked.status).json({ message: checked.message });
        return;
      }
    }
    await fs.promises.rm(getEpisodeVideoStagingPath(episodeId), { force: true });
    const directory = getEpisodeMediaStagingDirectory(episodeId);
    const files = await fs.promises.readdir(directory).catch(() => [] as string[]);
    await Promise.all(files.filter((name) => /^episode-video-[a-f0-9-]+\.upload$/iu.test(name))
      .map((name) => fs.promises.rm(path.join(directory, name), { force: true }).catch(() => undefined)));
    res.json({ episodeId, message: "Pending episode video removed. Any previously saved video remains available." });
  } catch (error) {
    next(error);
  }
});

episodesRouter.post("/drafts", requireAuth, async (req, res, next) => {
  try {
    await cleanupExpiredTrailerVideoDrafts();
    const body = z.object({ episodeId: z.coerce.number().int().positive() }).strict().safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ message: "episodeId must be a positive integer" });
      return;
    }
    try {
      res.status(201).json(await reserveTrailerVideoDraft(body.data.episodeId, req.user?.email ?? ""));
    } catch (error) {
      const message = error instanceof Error ? error.message : "Episode draft could not be reserved";
      res.status(message === "Episode already exists" ? 409 : 409).json({ message });
    }
  } catch (error) {
    next(error);
  }
});

episodesRouter.post("/:episodeId/trailer-video", requireAuth, (req, res, next) => {
  const episodeId = Number(req.params.episodeId);
  if (!Number.isInteger(episodeId) || episodeId <= 0) {
    res.status(400).json({ message: "Invalid episodeId" });
    return;
  }
  const currentEpisode = episodeRepository.findByEpisodeId(episodeId);
  if (isNewEpisodeOperation(req) && currentEpisode && !currentEpisode.isDraft) {
    res.status(409).json({
      message: "This internal episode ID was already saved. Reload the form so a new ID can be assigned before uploading.",
    });
    return;
  }
  const draftId = trailerVideoDraftId(req);
  if (!currentEpisode || currentEpisode.isDraft) {
    const checked = checkTrailerVideoDraft(draftId, episodeId, req.user?.email ?? "", { allowStaged: true });
    if (!checked.ok) {
      res.status(checked.status).json({ message: checked.message });
      return;
    }
  } else if (draftId) {
    const checked = checkTrailerVideoDraft(draftId, episodeId, req.user?.email ?? "", { allowStaged: true });
    if (!checked.ok) {
      res.status(checked.status).json({ message: checked.message });
      return;
    }
  }

  trailerVideoUpload(req, res, async (error) => {
    if (error) {
      await fs.promises.rm(getEpisodeMediaStagingPath(episodeId, "trailerVideo"), { force: true }).catch(() => undefined);
      next(error);
      return;
    }

    const file = req.file;

    try {
      if (!Number.isInteger(episodeId) || episodeId <= 0) {
        if (file) await fs.promises.unlink(file.path).catch(() => undefined);
        res.status(400).json({ message: "Invalid episodeId" });
        return;
      }

      if (!file) {
        res.status(400).json({ message: "File upload is required" });
        return;
      }

      if (!currentEpisode || currentEpisode.isDraft) {
        const checked = checkTrailerVideoDraft(draftId, episodeId, req.user?.email ?? "", { allowStaged: true });
        if (!checked.ok) {
          await fs.promises.unlink(file.path).catch(() => undefined);
          res.status(checked.status).json({ message: checked.message });
          return;
        }
        const response: EpisodeTrailerVideoUploadResponse = {
          episodeId,
          draftId: checked.reservation.draftId,
          state: "staged",
          trailerVideoFileName: null,
          message: "Trailer video staged; save the episode to finalize it.",
        };
        episodeRepository.updateTrailerVideoDraftState(checked.reservation.draftId, "staged");
        // Staging is local-only. The operator explicitly starts YouTube transfer
        // through POST /youtube-trailer-jobs after reviewing the staged MP4.
        res.json({ ...response, youtubeJob: null });
        return;
      }

      const updated = await replaceEpisodeTrailerVideo(episodeId, file.path);
      if (!updated) {
        res.status(404).json({ message: "Episode not found" });
        return;
      }

      res.json({
        ...updated,
        episodeId,
        draftId: null,
        state: "finalized",
        trailerVideoFileName: updated.trailerVideoFileName ?? getEpisodeMediaRelativePath(episodeId, "trailerVideo"),
        trailerVideoSyncStatus: updated.trailerVideoSyncStatus,
        message: "Trailer video finalized.",
      } satisfies EpisodeTrailerVideoUploadResponse);
    } catch (caught) {
      const preserveForRecovery = caught && typeof caught === "object" && "preserveTrailerVideoStaging" in caught;
      if (file && !preserveForRecovery) await fs.promises.unlink(file.path).catch(() => undefined);
      next(caught);
    }
  });
});

makeDeleteRoute("audio", uploadSpecs.audio);
makeDeleteRoute("trailer", uploadSpecs.trailer);
makeDeleteRoute("cover", uploadSpecs.cover);
makeDeleteRoute("cover-webp", uploadSpecs.coverLow);

episodesRouter.delete("/:episodeId/trailer-video", requireAuth, async (req, res, next) => {
  try {
    const episodeId = Number(req.params.episodeId);
    if (!Number.isInteger(episodeId) || episodeId <= 0) {
      res.status(400).json({ message: "Invalid episodeId" });
      return;
    }
    const episode = episodeRepository.findByEpisodeId(episodeId);
    if (!episode) {
      res.status(404).json({ message: "Episode not found" });
      return;
    }
    if (episode.isDraft) {
      res.status(409).json({ message: "Save Episode before committing trailer publication metadata." });
      return;
    }
    const jobs = youtubeTrailerJobRepository.findByEpisodeId(episodeId);
    await cleanupYoutubeTrailerVideos(jobs);
    await Promise.all([
      fs.promises.rm(getEpisodeMediaFinalPath(episodeId, "trailerVideo"), { force: true }),
      fs.promises.rm(getEpisodeMediaStagingPath(episodeId, "trailerVideo"), { force: true }),
    ]);
    episodeRepository.updateMedia(episodeId, { trailerVideoFileName: null, trailerVideoSyncStatus: "unpublished" });
    res.json({ episodeId, message: "Trailer video and associated YouTube videos removed." });
  } catch (error) {
    next(error);
  }
});

episodesRouter.get("/", requireAuth, async (_req, res, next) => {
  try {
    const episodes = episodeRepository.listAll();
    res.json(episodes);
  } catch (error) {
    next(error);
  }
});

episodesRouter.get("/references", requireAuth, async (_req, res, next) => {
  try {
    const catalog = episodeRepository.listStructuredEntryCatalog();
    res.json(catalog);
  } catch (error) {
    next(error);
  }
});

episodesRouter.get("/:episodeId/transcription", requireAuth, async (req, res, next) => {
  try {
    const episodeId = Number(req.params.episodeId);
    if (!Number.isInteger(episodeId) || episodeId <= 0) {
      res.status(400).json({ message: "Invalid episodeId" });
      return;
    }

    res.setHeader("Cache-Control", "no-store");
    res.json(getEpisodeTranscriptionStatus(episodeId));
  } catch (error) {
    next(error);
  }
});

const queueGroqEpisodeTranscription: RequestHandler = async (req, res, next) => {
  try {
    const episodeId = Number(req.params.episodeId);
    if (!Number.isInteger(episodeId) || episodeId <= 0) {
      res.status(400).json({ message: "Invalid episodeId" });
      return;
    }

    const audioPath = getEpisodeMediaStagingPath(episodeId, "audio");
    const finalizedAudioPath = getEpisodeMediaFinalPath(episodeId, "audio");
    if (!fs.existsSync(audioPath) && !fs.existsSync(finalizedAudioPath)) {
      res.status(404).json({ message: "Episode audio is not available for Groq transcription" });
      return;
    }

    await abortDraftEpisodeTranscription(episodeId);
    const draftState = await queueDraftEpisodeTranscription(episodeId, "groq");
    res.setHeader("Cache-Control", "no-store");
    res.json({
      episodeId,
      queued: draftState.queued,
      version: draftState.version,
      status: draftState.status,
      progress: draftState.progress,
      transcriptError: draftState.error ?? null,
      message: draftState.status === "error"
        ? `Groq transcription could not start: ${draftState.error ?? "unknown error"}`
        : "Groq transcription started.",
    });
  } catch (error) {
    next(error);
  }
};

episodesRouter.post("/:episodeId/transcription/groq", requireAuth, episodeSourceMutationLockMiddleware, queueGroqEpisodeTranscription);
// Temporary compatibility alias for already-deployed Admin Web clients.
episodesRouter.post("/:episodeId/transcription/whisper", requireAuth, episodeSourceMutationLockMiddleware, queueGroqEpisodeTranscription);

episodesRouter.get("/:episodeId/episodes-generated-summary", noStoreHashtagAuthoring, requireAuth, async (req, res, next) => {
  try {
    const episodeId = Number(req.params.episodeId);
    if (!Number.isInteger(episodeId) || episodeId <= 0) {
      res.status(400).json({ message: "Invalid episodeId" });
      return;
    }

    res.json(getEpisodeDraftSummary(episodeId));
  } catch (error) {
    next(error);
  }
});

episodesRouter.post("/:episodeId/hashtag-lookup", noStoreHashtagAuthoring, requireAuth, async (req, res, next) => {
  try {
    const episodeId = Number(req.params.episodeId);
    if (!Number.isInteger(episodeId) || episodeId <= 0) {
      res.status(400).json({ message: "Invalid episodeId" });
      return;
    }

    const body = manualHashtagLookupSchema.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ message: "tag must be one nonempty hashtag without whitespace" });
      return;
    }

    const lookup = await hashtagSearchService.lookup(body.data.tag, "manual");
    if (lookup.errorCategory === "invalid_provider_response") {
      res.status(400).json({ message: "tag must be one nonempty hashtag without whitespace" });
      return;
    }

    const safe = {
      displayTag: lookup.displayTag,
      normalizedTag: lookup.normalizedTag,
      approximateCount: lookup.approximateCount,
      retrievedAt: lookup.retrievedAt,
      regionCode: lookup.regionCode,
      relevanceLanguage: lookup.relevanceLanguage,
      source: lookup.source,
      cacheStatus: lookup.cacheStatus,
      state: lookup.ok ? "available" : "unavailable",
      errorCategory: lookup.errorCategory,
      retryAt: lookup.retryAt,
    } as const;
    if (!lookup.ok) {
      res.status(lookup.errorCategory === "quota_exhausted" ? 429 : 503).json(safe);
      return;
    }
    res.json(safe);
  } catch (error) {
    next(error);
  }
});

episodesRouter.post("/:episodeId/artifacts/jobs", noStoreArtifactPreparation, requireAuth, async (req, res, next) => {
  try {
    const episodeId = Number(req.params.episodeId);
    if (!Number.isInteger(episodeId) || episodeId <= 0) {
      res.status(400).json({ message: "Invalid episodeId" });
      return;
    }

    const body = artifactJobRequestSchema.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ message: "artifacts must be a nonempty array of canonical selectors when supplied" });
      return;
    }

    let selectedArtifacts;
    try {
      selectedArtifacts = parseEpisodeArtifactSelectors(body.data?.artifacts?.join(","));
    } catch (error) {
      if (error instanceof EpisodeArtifactSelectorValidationError) {
        res.status(400).json({ message: error.message });
        return;
      }
      throw error;
    }

    const episode = episodeRepository.findByEpisodeId(episodeId);
    if (!episode) {
      res.status(404).json({ message: "Episode not found" });
      return;
    }

    const preflight = await preflightEpisodeArtifactDownloads(episodeId, selectedArtifacts);
    if (preflight.available.length === 0) {
      res.status(404).json({ message: "No requested artifacts found" });
      return;
    }

    const status = await prepareEpisodeArtifactArchive(episodeId, selectedArtifacts);
    logArtifactPreparation({
      event: status.state === "completed" ? "cache-hit" : "queued",
      episodeId,
      selectors: status.requested,
    });
    res.setHeader("Location", `/v1/episodes/${episodeId}/artifacts/jobs/${status.jobId}`);
    res.status(status.state === "completed" ? 200 : 202).json(status);
  } catch (error) {
    next(error);
  }
});

episodesRouter.post("/:episodeId/youtube-trailer-jobs/commit", noStoreYoutubeTrailerJobs, requireAuth, async (req, res, next) => {
  try {
    const episodeId = Number(req.params.episodeId);
    const episode = episodeRepository.findByEpisodeId(episodeId);
    if (!episode) {
      res.status(404).json({ message: "Episode not found" });
      return;
    }
    const current = getYoutubeTrailerJob(episodeId, typeof req.body?.jobId === "string" ? req.body.jobId : "")
      ?? await getCurrentYoutubeTrailerJob(episodeId);
    if (!current) {
      res.status(404).json({ message: "YouTube trailer job not found" });
      return;
    }
    const body = youtubeTrailerCommitSchema.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ message: "Save publication metadata must contain a title and up to three hashtags." });
      return;
    }
    // The browser may still hold an old draft title. Commit only the canonical
    // row saved by the episode transaction, never caller-provided metadata.
    const publicationMetadata = {
      title: episode.title,
      summary: episode.summary ?? "",
      hashtags: (episode.instagramHashtags ?? []).slice(0, 3),
    };
    try {
      assembleYoutubeTrailerTitle(publicationMetadata);
    } catch (error) {
      res.status(400).json({ message: error instanceof Error ? error.message : "Invalid trailer publication metadata." });
      return;
    }
    const requested = youtubeTrailerJobRepository.requestPublication(current, publicationMetadata);
    const snapshot = requested ?? current;
    if (snapshot.status === "ready" || snapshot.publicationStatus === "public_confirmed") {
      await publishYoutubeTrailer(episodeId, snapshot.jobId, {
        title: publicationMetadata.title,
        hashtags: publicationMetadata.hashtags,
      });
    }
    res.status(snapshot.status === "ready" ? 200 : 202).json(toYoutubeTrailerJobStatusDto(snapshot));
  } catch (error) {
    next(error);
  }
});

episodesRouter.get("/:episodeId/artifacts/jobs/:jobId", noStoreArtifactPreparation, requireAuth, async (req, res, next) => {
  try {
    const episodeId = Number(req.params.episodeId);
    const jobId = req.params.jobId;
    if (!Number.isInteger(episodeId) || episodeId <= 0) {
      res.status(400).json({ message: "Invalid episodeId" });
      return;
    }
    if (typeof jobId !== "string" || jobId.length === 0) {
      res.status(404).json({ message: "Artifact job not found" });
      return;
    }

    const status = await getEpisodeArtifactPreparationStatus(episodeId, jobId);
    if (!status) {
      logArtifactPreparation({ event: "not-found", episodeId, selectors: [] });
      res.status(404).json({ message: "Artifact job not found" });
      return;
    }

    res.json(status);
  } catch (error) {
    next(error);
  }
});

episodesRouter.get("/:episodeId/artifacts/jobs/:jobId/download", noStoreArtifactPreparation, requireAuth, async (req, res, next) => {
  try {
    const episodeId = Number(req.params.episodeId);
    const jobId = req.params.jobId;
    if (!Number.isInteger(episodeId) || episodeId <= 0) {
      res.status(400).json({ message: "Invalid episodeId" });
      return;
    }
    if (typeof jobId !== "string" || jobId.length === 0) {
      res.status(404).json({ message: "Artifact job not found" });
      return;
    }

    const status = await getEpisodeArtifactPreparationStatus(episodeId, jobId);
    if (!status) {
      logArtifactPreparation({ event: "not-found", episodeId, selectors: [] });
      res.status(404).json({ message: "Artifact job not found" });
      return;
    }
    if (status.state !== "completed") {
      logArtifactPreparation({ event: "not-ready", episodeId, selectors: status.requested });
      res.status(409).json({ message: "Artifact archive is not ready" });
      return;
    }

    const download = await getValidatedEpisodeArtifactPreparationDownload(episodeId, jobId);
    if (!download) {
      logArtifactPreparation({ event: "not-found", episodeId, selectors: status.requested });
      res.status(404).json({ message: "Artifact job not found" });
      return;
    }

    res.status(200);
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="episode-${episodeId}-artifacts.zip"`);
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    if (download.status.missing.length > 0) {
      res.setHeader("X-Missing-Artifacts", download.status.missing.join(","));
    }
    download.stream.on("error", () => {
      console.error("Episode artifact preparation download failed", {
        episodeId,
        selectors: download.status.requested,
      });
      if (!res.destroyed) res.destroy();
    });
    logArtifactPreparation({ event: "downloaded", episodeId, selectors: download.status.requested });
    download.stream.pipe(res);
  } catch (error) {
    next(error);
  }
});

// Private YouTube transfer is a durable, API-owned lifecycle. These endpoints
// intentionally expose no public-publish, metadata, provider, or filesystem
// controls; operators can only start, poll, and request cancellation.
episodesRouter.post("/:episodeId/youtube-trailer-jobs", noStoreYoutubeTrailerJobs, requireAuth, async (req, res, next) => {
  try {
    const episodeId = Number(req.params.episodeId);
    if (!Number.isInteger(episodeId) || episodeId <= 0) {
      res.status(400).json({ message: "Invalid episodeId" });
      return;
    }
    const body = youtubeTrailerJobStartSchema.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ message: "Request body must contain only an optional title and summary." });
      return;
    }

    const episode = episodeRepository.findByEpisodeId(episodeId);
    if (!episode && body.data?.draftId) {
      const checked = checkTrailerVideoDraft(body.data.draftId, episodeId, req.user?.email ?? "", { allowStaged: true });
      if (!checked.ok) {
        res.status(checked.status).json({ message: checked.message });
        return;
      }
    }
    if (!episode && !body.data?.draftId) {
      res.status(404).json({ message: "Episode draft reservation is required before YouTube upload." });
      return;
    }
    if (episode?.isDraft) {
      const checked = checkTrailerVideoDraft(body.data?.draftId, episodeId, req.user?.email ?? "", { allowStaged: true });
      if (!checked.ok) {
        res.status(checked.status).json({ message: checked.message });
        return;
      }
    }
    const metadata = {
      title: body.data?.title ?? `Trailer - ${episode?.title ?? `Episode ${episodeId}`}`,
      summary: body.data?.summary ?? episode?.summary ?? "",
      hashtags: body.data?.hashtags ?? [],
    };
    try {
      assembleYoutubeTrailerTitle(metadata);
    } catch (error) {
      res.status(400).json({ message: error instanceof Error ? error.message : "Invalid trailer metadata." });
      return;
    }
    const job = await createYoutubeTrailerJob(episodeId, metadata);
    res.setHeader("Location", `/v1/episodes/${episodeId}/youtube-trailer-jobs/${job.jobId}`);
    res.status(job.status === "queued" ? 202 : 200).json(toYoutubeTrailerJobStatusDto(job));
  } catch (error) {
    if (error instanceof Error && error.message === "Final trailer-video source is missing") {
      res.status(404).json({ message: "Final trailer-video source is missing" });
      return;
    }
    next(error);
  }
});

episodesRouter.get("/:episodeId/youtube-trailer-jobs/current", noStoreYoutubeTrailerJobs, requireAuth, async (req, res, next) => {
  try {
    const episodeId = Number(req.params.episodeId);
    if (!Number.isInteger(episodeId) || episodeId <= 0) {
      res.status(400).json({ message: "Invalid episodeId" });
      return;
    }
    const job = await getCurrentYoutubeTrailerJob(episodeId);
    if (!job) {
      res.json(null);
      return;
    }
    res.json(toYoutubeTrailerJobStatusDto(job));
  } catch (error) {
    if (error instanceof Error && error.message === "Final trailer-video source is missing") {
      res.json(null);
      return;
    }
    next(error);
  }
});

episodesRouter.get("/:episodeId/youtube-trailer-jobs/:jobId", noStoreYoutubeTrailerJobs, requireAuth, (req, res, next) => {
  try {
    const episodeId = Number(req.params.episodeId);
    const parsedJobId = youtubeTrailerJobIdSchema.safeParse(req.params.jobId);
    if (!Number.isInteger(episodeId) || episodeId <= 0) {
      res.status(400).json({ message: "Invalid episodeId" });
      return;
    }
    if (!parsedJobId.success) {
      res.status(404).json({ message: "YouTube trailer job not found" });
      return;
    }

    const job = getYoutubeTrailerJob(episodeId, parsedJobId.data);
    if (!job) {
      res.status(404).json({ message: "YouTube trailer job not found" });
      return;
    }
    res.json(toYoutubeTrailerJobStatusDto(job));
  } catch (error) {
    next(error);
  }
});

episodesRouter.post("/:episodeId/youtube-trailer-jobs/:jobId/cancel", noStoreYoutubeTrailerJobs, requireAuth, (req, res, next) => {
  try {
    const episodeId = Number(req.params.episodeId);
    const parsedJobId = youtubeTrailerJobIdSchema.safeParse(req.params.jobId);
    if (!Number.isInteger(episodeId) || episodeId <= 0) {
      res.status(400).json({ message: "Invalid episodeId" });
      return;
    }
    if (!parsedJobId.success) {
      res.status(404).json({ message: "YouTube trailer job not found" });
      return;
    }
    if (!youtubeTrailerJobControlSchema.safeParse(req.body).success) {
      res.status(400).json({ message: "Request body must be empty when supplied" });
      return;
    }

    const job = requestYoutubeTrailerJobCancellation(episodeId, parsedJobId.data);
    if (!job) {
      res.status(404).json({ message: "YouTube trailer job not found" });
      return;
    }
    res.status(202).json(toYoutubeTrailerJobStatusDto(job));
  } catch (error) {
    next(error);
  }
});

episodesRouter.post("/:episodeId/youtube-trailer-jobs/:jobId/retry", noStoreYoutubeTrailerJobs, requireAuth, async (req, res, next) => {
  try {
    const episodeId = Number(req.params.episodeId);
    const parsedJobId = youtubeTrailerJobIdSchema.safeParse(req.params.jobId);
    if (!Number.isInteger(episodeId) || episodeId <= 0) {
      res.status(400).json({ message: "Invalid episodeId" });
      return;
    }
    if (!parsedJobId.success) {
      res.status(404).json({ message: "YouTube trailer job not found" });
      return;
    }
    if (!youtubeTrailerJobControlSchema.safeParse(req.body).success) {
      res.status(400).json({ message: "Request body must be empty when supplied" });
      return;
    }
    const job = await retryYoutubeTrailerJob(episodeId, parsedJobId.data);
    if (!job) {
      res.status(404).json({ message: "YouTube trailer job not found" });
      return;
    }
    res.status(202).json(toYoutubeTrailerJobStatusDto(job));
  } catch (error) {
    if (error instanceof Error && error.message === "Final trailer-video source is missing") {
      res.status(404).json({ message: "YouTube trailer job not found" });
      return;
    }
    next(error);
  }
});

episodesRouter.post("/:episodeId/youtube-trailer-jobs/:jobId/publish", noStoreYoutubeTrailerJobs, requireAuth, async (req, res, next) => {
  try {
    const episodeId = Number(req.params.episodeId);
    const parsedJobId = youtubeTrailerJobIdSchema.safeParse(req.params.jobId);
    if (!Number.isInteger(episodeId) || episodeId <= 0) {
      res.status(400).json({ message: "Invalid episodeId" });
      return;
    }
    if (!parsedJobId.success) {
      res.status(404).json({ message: "YouTube trailer job not found" });
      return;
    }
    const body = youtubeTrailerPublicationSchema.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ message: "Publication body must contain only a title and up to three hashtags." });
      return;
    }
    if (!config.youtube.trailerPublication.enabled) {
      res.status(503).json({ message: "YouTube trailer publication is disabled." });
      return;
    }

    const publication = await publishYoutubeTrailer(episodeId, parsedJobId.data, body.data);
    res.json(publication);
  } catch (error) {
    next(error);
  }
});

episodesRouter.get("/:episodeId/trailer-candidates/current", noStoreTrailerCandidateReview, requireAuth, async (req, res, next) => {
  try {
    if (!config.trailerCandidateRenderEnabled) {
      res.status(503).json({ code: "trailer_candidate_review_disabled", message: "Trailer candidate review is disabled." });
      return;
    }
    const episodeId = Number(req.params.episodeId);
    if (!Number.isSafeInteger(episodeId) || episodeId <= 0) {
      res.status(400).json({ code: "invalid_episode_id", message: "Episode ID is invalid." });
      return;
    }
    const candidate = await getCurrentTrailerCandidateReviewStatus(episodeId);
    if (!candidate) {
      res.status(404).json({ code: "trailer_candidate_not_found", message: "No current trailer candidate is available." });
      return;
    }
    res.json(candidate);
  } catch (error) {
    res.status(503).json({ code: "trailer_candidate_review_unavailable", message: "Trailer review status is temporarily unavailable." });
  }
});

episodesRouter.post("/:episodeId/trailer-candidates", noStoreTrailerCandidateReview, requireAuth, async (req, res) => {
  try {
    if (!config.trailerCandidateRenderEnabled) {
      res.status(503).json({ code: "trailer_candidate_review_disabled", message: "Trailer candidate generation is disabled." });
      return;
    }
    const episodeId = Number(req.params.episodeId);
    const body = trailerCandidateGenerationSchema.safeParse(req.body);
    if (!Number.isSafeInteger(episodeId) || episodeId <= 0 || !body.success || body.data.transcriptText.includes("\u0000")
      || Buffer.byteLength(body.data.transcriptText, "utf8") > 200_000) {
      res.status(400).json({ code: "invalid_trailer_candidate_request", message: "Trailer generation request is invalid or exceeds its limits." });
      return;
    }
    const ownerEmail = req.user?.email?.trim();
    if (!ownerEmail) {
      res.status(401).json({ code: "unauthorized", message: "An authenticated operator is required." });
      return;
    }
    const created = await createTrailerCandidateWithTranscript(
      episodeId,
      ownerEmail,
      body.data.expectedSourceFingerprint,
      body.data.transcriptText,
      body.data.includeTimedCaptions === false ? "disabled" : "automatic",
    );
    const status = await getTrailerCandidateReviewStatus(episodeId, created.candidateId);
    if (!status) {
      res.status(409).json({ code: "trailer_candidate_source_changed", message: "Trailer inputs changed before the candidate could be queued. Refresh the assets and try again." });
      return;
    }
    res.status(created.reused ? 200 : 202).json(status);
  } catch (error) {
    if (error instanceof StaleTrailerCandidateSourceError) {
      res.status(409).json({ code: "trailer_candidate_source_changed", message: "Trailer inputs changed. Refresh the current candidate before generating again." });
      return;
    }
    res.status(400).json({ code: "trailer_candidate_request_rejected", message: "Trailer generation could not be queued. Verify the current cover and trailer audio." });
  }
});

episodesRouter.post("/:episodeId/trailer-candidates/:candidateId/retry", noStoreTrailerCandidateReview, requireAuth, async (req, res) => {
  if (!config.trailerCandidateRenderEnabled) {
    res.status(503).json({ code: "trailer_candidate_review_disabled", message: "Trailer candidate generation is disabled." });
    return;
  }
  const episodeId = Number(req.params.episodeId);
  const candidateId = z.string().uuid().safeParse(req.params.candidateId);
  const body = trailerCandidateRetrySchema.safeParse(req.body);
  if (!Number.isSafeInteger(episodeId) || episodeId <= 0 || !candidateId.success || !body.success) {
    res.status(400).json({ code: "invalid_trailer_candidate_retry", message: "Trailer generation retry request is invalid." });
    return;
  }
  const result = await retryTrailerCandidateGeneration(episodeId, candidateId.data, body.data.expectedSourceFingerprint);
  if (!result.candidate) {
    const status = result.conflictCode === "not_found" ? 404 : 409;
    const code = result.conflictCode === "source_changed" ? "trailer_candidate_source_changed"
      : result.conflictCode === "not_retryable" ? "trailer_candidate_not_retryable" : "trailer_candidate_not_found";
    res.status(status).json({ code, message: "This trailer candidate cannot be retried in its current state." });
    return;
  }
  const review = await getTrailerCandidateReviewStatus(episodeId, result.candidate.candidateId);
  if (!review) {
    res.status(409).json({ code: "trailer_candidate_source_changed", message: "Trailer inputs changed. Generate a new candidate from the current assets." });
    return;
  }
  res.status(202).json(review);
});

episodesRouter.get("/:episodeId/trailer-candidates/:candidateId", noStoreTrailerCandidateReview, requireAuth, async (req, res, next) => {
  try {
    if (!config.trailerCandidateRenderEnabled) {
      res.status(503).json({ code: "trailer_candidate_review_disabled", message: "Trailer candidate review is disabled." });
      return;
    }
    const episodeId = Number(req.params.episodeId);
    const candidateId = z.string().uuid().safeParse(req.params.candidateId);
    if (!Number.isSafeInteger(episodeId) || episodeId <= 0 || !candidateId.success) {
      res.status(404).json({ code: "trailer_candidate_not_found", message: "Trailer candidate was not found." });
      return;
    }
    const candidate = await getTrailerCandidateReviewStatus(episodeId, candidateId.data);
    if (!candidate) {
      res.status(404).json({ code: "trailer_candidate_not_found", message: "Trailer candidate was not found." });
      return;
    }
    res.json(candidate);
  } catch (error) {
    res.status(503).json({ code: "trailer_candidate_review_unavailable", message: "Trailer review status is temporarily unavailable." });
  }
});

episodesRouter.post("/:episodeId/trailer-candidates/:candidateId/preview-grant", noStoreTrailerCandidateReview, requireAuth, async (req, res) => {
  try {
    if (!config.trailerCandidateRenderEnabled) {
      res.status(503).json({ code: "trailer_candidate_review_disabled", message: "Trailer candidate review is disabled." });
      return;
    }
    const episodeId = Number(req.params.episodeId);
    const candidateId = z.string().uuid().safeParse(req.params.candidateId);
    const body = trailerPreviewGrantBodySchema.safeParse(req.body);
    if (!Number.isSafeInteger(episodeId) || episodeId <= 0 || !candidateId.success || !body.success) {
      res.status(400).json({ code: "invalid_preview_grant_request", message: "Trailer preview request is invalid." });
      return;
    }
    const output = await getValidatedTrailerCandidatePreviewOutput(episodeId, candidateId.data);
    if (!output) {
      res.status(404).json({ code: "trailer_candidate_not_found", message: "Trailer candidate is not available for preview." });
      return;
    }
    const now = Date.now();
    pruneTrailerPreviewGrants(now);
    if (trailerPreviewGrants.size >= TRAILER_PREVIEW_GRANT_LIMIT) {
      res.status(429).json({ code: "preview_grant_capacity", message: "Trailer preview is temporarily unavailable. Try again shortly." });
      return;
    }
    const grant = randomBytes(32).toString("base64url");
    const expiresAt = now + TRAILER_PREVIEW_GRANT_TTL_MS;
    trailerPreviewGrants.set(grant, {
      episodeId,
      candidateId: candidateId.data,
      outputSha256: output.outputSha256,
      expiresAt,
    });
    res.status(201).json({
      episodeId,
      candidateId: candidateId.data,
      previewUrl: `/v1/episodes/${episodeId}/trailer-candidates/${candidateId.data}/preview?grant=${grant}`,
      expiresAt: new Date(expiresAt).toISOString(),
    });
  } catch {
    res.status(404).json({ code: "trailer_candidate_not_found", message: "Trailer candidate is not available for preview." });
  }
});

episodesRouter.get("/:episodeId/trailer-candidates/:candidateId/preview", noStoreTrailerCandidateReview, async (req, res) => {
  // The private preview is consumed by the admin web on a different origin/port.
  // Override Helmet's global `same-origin` policy only for this opaque-grant route.
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  let handle: fs.promises.FileHandle | null = null;
  let streaming = false;
  try {
    if (!config.trailerCandidateRenderEnabled) {
      res.status(503).json({ code: "trailer_candidate_review_disabled", message: "Trailer candidate review is disabled." });
      return;
    }
    const episodeId = Number(req.params.episodeId);
    const candidateId = z.string().uuid().safeParse(req.params.candidateId);
    const grantValue = req.query.grant;
    if (!Number.isSafeInteger(episodeId) || episodeId <= 0 || !candidateId.success
      || typeof grantValue !== "string" || !/^[A-Za-z0-9_-]{43}$/u.test(grantValue)) {
      res.status(404).json({ code: "trailer_candidate_not_found", message: "Trailer preview is unavailable." });
      return;
    }
    const grant = trailerPreviewGrants.get(grantValue);
    if (!grant || grant.expiresAt <= Date.now() || grant.episodeId !== episodeId || grant.candidateId !== candidateId.data) {
      if (grant?.expiresAt && grant.expiresAt <= Date.now()) trailerPreviewGrants.delete(grantValue);
      res.status(404).json({ code: "trailer_candidate_not_found", message: "Trailer preview is unavailable." });
      return;
    }
    const output = await getValidatedTrailerCandidatePreviewOutput(episodeId, candidateId.data, grant.outputSha256);
    if (!output) {
      trailerPreviewGrants.delete(grantValue);
      res.status(404).json({ code: "trailer_candidate_not_found", message: "Trailer preview is unavailable." });
      return;
    }
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
    handle = await fs.promises.open(output.filePath, flags);
    const openedPath = await fs.promises.realpath(`/proc/self/fd/${handle.fd}`);
    const privateRoot = await assertPrivateTrailerCandidateRoot();
    const relativeOpenedPath = path.relative(privateRoot, openedPath);
    if (relativeOpenedPath.startsWith(`..${path.sep}`) || relativeOpenedPath === ".." || path.isAbsolute(relativeOpenedPath)) {
      throw new Error("Private preview path validation failed");
    }
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error("Private preview output is unavailable");
    const evidence = await hashOpenedFile(handle);
    if (evidence.sha256 !== grant.outputSha256 || evidence.sha256 !== output.outputSha256 || evidence.bytes !== output.outputBytes || stat.size !== evidence.bytes) {
      trailerPreviewGrants.delete(grantValue);
      res.status(404).json({ code: "trailer_candidate_not_found", message: "Trailer preview is unavailable." });
      return;
    }
    const range = parseSingleByteRange(req.get("range"), evidence.bytes);
    if (range === "invalid") {
      res.status(416).setHeader("Content-Range", `bytes */${evidence.bytes}`).end();
      return;
    }
    const start = range?.start ?? 0;
    const end = range?.end ?? evidence.bytes - 1;
    res.status(range ? 206 : 200);
    res.setHeader("Content-Type", "video/mp4");
    res.setHeader("Content-Length", String(end - start + 1));
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Content-Disposition", "inline; filename=trailer-preview.mp4");
    if (range) res.setHeader("Content-Range", `bytes ${start}-${end}/${evidence.bytes}`);
    const stream = handle.createReadStream({ start, end, autoClose: false });
    streaming = true;
    const closeHandle = (): void => {
      const active = handle;
      handle = null;
      void active?.close().catch(() => undefined);
    };
    stream.once("error", () => { closeHandle(); res.destroy(); });
    stream.once("end", closeHandle);
    stream.pipe(res);
  } catch {
    if (!res.headersSent) res.status(404).json({ code: "trailer_candidate_not_found", message: "Trailer preview is unavailable." });
    else res.destroy();
  } finally {
    if (handle && !streaming) await handle.close().catch(() => undefined);
  }
});

episodesRouter.post("/:episodeId/trailer-candidates/:candidateId/decision", requireAuth, async (req, res, next) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    if (!config.trailerCandidateRenderEnabled) {
      res.status(503).json({ code: "trailer_candidate_decision_disabled", message: "Trailer candidate decisions are disabled." });
      return;
    }
    const episodeId = Number(req.params.episodeId);
    const candidateId = z.string().uuid().safeParse(req.params.candidateId);
    const body = trailerCandidateDecisionSchema.safeParse(req.body);
    if (!Number.isSafeInteger(episodeId) || episodeId <= 0 || !candidateId.success || !body.success) {
      res.status(400).json({ code: "invalid_decision_request", message: "Trailer candidate decision request is invalid." });
      return;
    }
    const result = await decideTrailerCandidate({
      episodeId,
      candidateId: candidateId.data,
      ...body.data,
      actorEmail: req.user?.email ?? "",
    });
    if (result.status === "conflict") {
      const status = result.code === "unauthorized" ? 401 : result.code === "not_found" ? 404 : 409;
      res.status(status).json({ code: result.code, message: "Trailer candidate decision could not be applied." });
      return;
    }
    res.json(result);
  } catch (error) {
    next(error);
  }
});

const trailerReplacementRevisionSchema = z.string().regex(/^episode:([1-9][0-9]*):[a-f0-9]{64}$/u);
const trailerRetirementConfirmationSchema = z.object({
  predecessorRemoteId: z.string().trim().min(1).max(200),
  confirmation: z.literal("removed_manually"),
}).strict();

episodesRouter.get("/:episodeId/trailer-replacements/:sourceRevision", noStoreTrailerReplacement, requireAuth, (req, res) => {
  if (!config.trailerCandidateRenderEnabled) {
    res.status(503).json({ code: "trailer_replacement_disabled", message: "Trailer replacement status is disabled." });
    return;
  }
  const episodeId = Number(req.params.episodeId);
  const revision = trailerReplacementRevisionSchema.safeParse(req.params.sourceRevision);
  if (!Number.isSafeInteger(episodeId) || episodeId <= 0 || !revision.success || !revision.data.startsWith(`episode:${episodeId}:`)) {
    res.status(400).json({ code: "invalid_trailer_replacement", message: "Trailer replacement identity is invalid." });
    return;
  }
  const status = getTrailerReplacementStatus(episodeId, revision.data);
  if (!status) {
    res.status(404).json({ code: "trailer_replacement_not_found", message: "Trailer replacement was not found." });
    return;
  }
  res.json(status);
});

episodesRouter.post("/:episodeId/trailer-replacements/:sourceRevision/destinations/:destination/retirement/confirm", noStoreTrailerReplacement, requireAuth, (req, res) => {
  if (!config.trailerCandidateRenderEnabled) {
    res.status(503).json({ code: "trailer_replacement_disabled", message: "Trailer replacement status is disabled." });
    return;
  }
  const episodeId = Number(req.params.episodeId);
  const revision = trailerReplacementRevisionSchema.safeParse(req.params.sourceRevision);
  const destination = req.params.destination;
  const body = trailerRetirementConfirmationSchema.safeParse(req.body);
  if (!Number.isSafeInteger(episodeId) || episodeId <= 0 || !revision.success || !revision.data.startsWith(`episode:${episodeId}:`)
    || (destination !== "instagram_reel" && destination !== "facebook_native_video") || !body.success) {
    res.status(400).json({ code: "invalid_retirement_confirmation", message: "Trailer retirement confirmation is invalid." });
    return;
  }
  const actorEmail = req.user?.email ?? "";
  if (!actorEmail.trim()) {
    res.status(401).json({ code: "unauthorized", message: "An authenticated operator is required." });
    return;
  }
  const result = confirmManualTrailerRetirement({
    episodeId,
    sourceRevision: revision.data,
    destination,
    predecessorRemoteId: body.data.predecessorRemoteId,
    actorEmail,
  });
  if (result.status === "not_found") {
    res.status(404).json({ code: "trailer_retirement_not_found", message: "Pending trailer retirement was not found." });
    return;
  }
  if (result.status === "conflict" || !result.effect) {
    res.status(409).json({ code: "trailer_retirement_conflict", message: "Trailer retirement does not match the pending published predecessor." });
    return;
  }
  res.json({
    status: result.status,
    sourceRevision: revision.data,
    destination,
    predecessor: result.effect.predecessor,
    successor: result.effect.remoteId ? { remoteId: result.effect.remoteId, permalink: result.effect.permalink } : null,
    retirementStatus: result.effect.retirementStatus,
    retirementActorEmail: result.effect.retirementActorEmail,
    retirementConfirmedAt: result.effect.retirementConfirmedAt,
    replacementComplete: result.effect.replacementComplete,
  });
});

episodesRouter.get("/:episodeId", requireAuth, async (req, res, next) => {
  try {
    const episodeId = Number(req.params.episodeId);
    const episode = episodeRepository.findByEpisodeId(episodeId);
    if (!episode) {
      res.status(404).json({ message: "Episode not found" });
      return;
    }
    res.json(episode);
  } catch (error) {
    next(error);
  }
});

episodesRouter.post("/", requireAuth, async (req, res, next) => {
  let createdEpisodeId: number | null = null;
  let createdMediaUpdates: Awaited<ReturnType<typeof promoteStagedMedia>> = {};
  let draftForRetry: { draftId: string; episodeId: number; ownerEmail: string } | null = null;
  try {
    const requestedEpisodeId = Number(req.body?.episodeId);
    const requestedDraftId = typeof req.body?.draftId === "string" ? req.body.draftId : undefined;
    const currentEpisode = episodeRepository.findByEpisodeId(requestedEpisodeId);
    const activeDraft = !requestedDraftId && currentEpisode?.isDraft
      ? episodeRepository.findActiveTrailerVideoDraftByEpisodeId(requestedEpisodeId)
      : null;
    const draftId = requestedDraftId ?? activeDraft?.draftId;
    const draftCheck = draftId !== undefined
      ? checkTrailerVideoDraft(draftId, requestedEpisodeId, req.user?.email ?? "", { allowStaged: true })
      : null;
    if (draftCheck && !draftCheck.ok) {
      res.status(draftCheck.status).json({ message: draftCheck.message });
      return;
    }
    const payload = episodeCreateSchema.parse(req.body);
    payload.title = buildCanonicalEpisodeTitle(payload);
    if (draftCheck && payload.episodeId !== draftCheck.reservation.episodeId) {
      res.status(403).json({ message: "Episode draft reservation does not match episodeId" });
      return;
    }
    if (draftCheck) {
      draftForRetry = {
        draftId: draftCheck.reservation.draftId,
        episodeId: draftCheck.reservation.episodeId,
        ownerEmail: req.user?.email ?? "",
      };
    }
    const created = episodeRepository.create(payload);
    createdEpisodeId = created.episodeId;
    let trailerVideoFinalized: EpisodeTrailerVideoUploadResponse | null = null;
    const trailerVideoStagingPath = getEpisodeMediaStagingPath(created.episodeId, "trailerVideo");
    const trailerVideoStaged = await fs.promises.access(trailerVideoStagingPath).then(() => true).catch(() => false);
    if (draftCheck && trailerVideoStaged) {
      const promoted = await replaceEpisodeTrailerVideo(created.episodeId, trailerVideoStagingPath);
      if (promoted) {
        trailerVideoFinalized = {
          episodeId: created.episodeId,
          draftId: draftCheck.reservation.draftId,
          state: "finalized",
          trailerVideoFileName: promoted.trailerVideoFileName ?? getEpisodeMediaRelativePath(created.episodeId, "trailerVideo"),
          trailerVideoSyncStatus: promoted.trailerVideoSyncStatus,
          message: "Trailer video finalized.",
        };
      }
    }
    const mediaUpdates = await withEpisodeSourceMutationLock(created.episodeId, () => promoteStagedMedia(created.episodeId));
    createdMediaUpdates = mediaUpdates;
    const transcriptState = await syncDraftEpisodeTranscription(created.episodeId);

    if (transcriptState.status === "done" && transcriptState.transcriptFileName) {
      episodeRepository.markTranscriptionDone(created.episodeId, transcriptState.transcriptFileName);
    } else if (transcriptState.status === "pending" || transcriptState.status === "processing") {
      episodeRepository.queueTranscription(created.episodeId);
    } else if (transcriptState.status === "error") {
      episodeRepository.markTranscriptionError(created.episodeId, "Draft transcription failed");
    }

    // Persist the promotion outbox whenever final trailer media exists.  The
    // transport flag only controls delivery, so an operational toggle cannot
    // silently lose the immediate trailer/early-access intent from Save.
    const promotionResult = await withEpisodeSourceMutationLock(created.episodeId, () =>
      withEpisodeAudioTags(created.episodeId, payload, async (metadata, onCommitted) => {
        if (metadata) Object.assign(payload, metadata);
        return saveEpisodeAndQueuePromotion({ episodeId: created.episodeId, payload, mediaUpdates, onCommitted });
      }));
    if (!promotionResult && config.promotion.legacyLaunchEnabled) {
      await queueLaunchNotification(created.episodeId);
    }
    const finalDoc = promotionResult?.episode ?? (
      Object.keys(mediaUpdates).length === 0
        ? episodeRepository.findByEpisodeId(created.episodeId)
        : episodeRepository.updateMedia(created.episodeId, mediaUpdates)
    );
    if (!finalDoc) {
      throw new Error("Episode could not be finalized");
    }
    await finishEpisodeVideoReplacement(created.episodeId, mediaUpdates, null);
    if (draftCheck) {
      const consumed = consumeTrailerVideoDraft(draftCheck.reservation.draftId, created.episodeId, req.user?.email ?? "");
      if (!consumed.ok) {
        throw new Error(consumed.message);
      }
      draftForRetry = null;
    }
    try {
      await cleanupUnusedTrailerCandidatesAfterEpisodeSave(created.episodeId);
    } catch (cleanupError) {
      console.warn("Unused trailer candidate files could not be cleaned after episode save; cleanup will retry later", cleanupError instanceof Error ? cleanupError.message : String(cleanupError));
    }
    queueCoverMosaicRefresh();
    res.status(201).json({
      ...finalDoc,
      ...(promotionResult?.promotionError ? { promotion: { status: "failed", error: promotionResult.promotionError } } : {}),
      ...(trailerVideoFinalized ?? {}),
    });
  } catch (error) {
    if (createdEpisodeId !== null) {
      // A failed create must not leave a partially persisted row. The reservation
      // remains owner-bound so a retained staged file can be retried safely.
      episodeRepository.delete(createdEpisodeId);
      episodeRepository.deleteDraftEpisodeIfUnused(createdEpisodeId);
      await fs.promises.rm(getEpisodeMediaFinalPath(createdEpisodeId, "trailerVideo"), { force: true }).catch(() => undefined);
      await removeStoredEpisodeVideo(createdEpisodeId, createdMediaUpdates.episodeVideoFileName).catch(() => undefined);
    }
    if (draftForRetry) {
      restoreTrailerVideoDraftForRetry(draftForRetry.draftId, draftForRetry.episodeId, draftForRetry.ownerEmail);
    }
    next(error);
  }
});

episodesRouter.put("/:episodeId", requireAuth, episodeSourceMutationLockMiddleware, async (req, res, next) => {
  let routeId: number | null = null;
  let mediaUpdates: Awaited<ReturnType<typeof promoteStagedMedia>> = {};
  let previousEpisodeVideoFileName: string | null | undefined;
  try {
    const episodeId = Number(req.params.episodeId);
    routeId = episodeId;
    const payload = episodeSchema.parse({ ...req.body, episodeId });
    payload.title = buildCanonicalEpisodeTitle(payload);
    const existing = episodeRepository.findByEpisodeId(episodeId);
    if (!existing) {
      res.status(404).json({ message: "Episode not found" });
      return;
    }
    previousEpisodeVideoFileName = existing.episodeVideoFileName;

    mediaUpdates = await promoteStagedMedia(episodeId);
    if (mediaUpdates.fileName) {
      await clearEpisodeTranscription(episodeId);
      await queueEpisodeTranscription(episodeId);
    }
    // See create: retain an outbox intent even while delivery is disabled.
    const promotionResult = await withEpisodeAudioTags(episodeId, payload, async (metadata, onCommitted) => {
      if (metadata) Object.assign(payload, metadata);
      return saveEpisodeAndQueuePromotion({ episodeId, payload, mediaUpdates, onCommitted });
    });
    if (!promotionResult) {
      episodeRepository.update(episodeId, payload);
      if (config.promotion.legacyLaunchEnabled) {
        await queueLaunchNotification(episodeId);
      }
    }
    const finalDoc = promotionResult?.episode ?? (
      Object.keys(mediaUpdates).length === 0
        ? episodeRepository.findByEpisodeId(episodeId)
        : episodeRepository.updateMedia(episodeId, mediaUpdates)
    );
    if (finalDoc) {
      await finishEpisodeVideoReplacement(episodeId, mediaUpdates, previousEpisodeVideoFileName);
      try {
        await cleanupUnusedTrailerCandidatesAfterEpisodeSave(episodeId);
      } catch (cleanupError) {
        console.warn("Unused trailer candidate files could not be cleaned after episode save; cleanup will retry later", cleanupError instanceof Error ? cleanupError.message : String(cleanupError));
      }
    }
    queueCoverMosaicRefresh();
    res.json({
      ...(finalDoc ?? existing),
      ...(promotionResult?.promotionError ? { promotion: { status: "failed", error: promotionResult.promotionError } } : {}),
    });
  } catch (error) {
    if (routeId && mediaUpdates.episodeVideoFileName) {
      const current = episodeRepository.findByEpisodeId(routeId);
      if (current?.episodeVideoFileName !== mediaUpdates.episodeVideoFileName) {
        await removeStoredEpisodeVideo(routeId, mediaUpdates.episodeVideoFileName).catch(() => undefined);
      }
    }
    next(error);
  }
});

episodesRouter.delete("/:episodeId", requireAuth, episodeSourceMutationLockMiddleware, async (req, res, next) => {
  try {
    const episodeId = Number(req.params.episodeId);
    if (!Number.isInteger(episodeId) || episodeId <= 0) {
      res.status(400).json({ message: "Invalid episodeId" });
      return;
    }

    const episode = episodeRepository.findByEpisodeId(episodeId);
    if (!episode) {
      res.status(404).json({ message: "Episode not found" });
      return;
    }

    const snapshotPath = path.join(config.media.backupEpisodesDir, String(episodeId), "episode.json");
    await fs.promises.mkdir(path.dirname(snapshotPath), { recursive: true });
    await fs.promises.writeFile(snapshotPath, JSON.stringify(episode, null, 2), "utf8");

    for (const spec of Object.values(uploadSpecs)) {
      const currentFileName = (episode as any)[spec.field] || spec.buildFileName(episodeId);
      const finalPath = getEpisodeMediaFinalPath(episodeId, spec.kind);
      const stagingPath = getEpisodeMediaStagingPath(episodeId, spec.kind);
      const backupPath = getEpisodeMediaBackupPath(episodeId, spec.kind);
      await moveExistingFileToBackup(finalPath, stagingPath, backupPath);
    }

    if (episode.episodeVideoFileName) {
      const videoPath = getEpisodeVideoFinalPath(episodeId, path.basename(episode.episodeVideoFileName));
      const videoBackupDirectory = path.join(config.media.backupEpisodesDir, String(episodeId));
      await fs.promises.mkdir(videoBackupDirectory, { recursive: true });
      await fs.promises.access(videoPath).then(() => moveFile(videoPath, path.join(videoBackupDirectory, path.basename(videoPath)))).catch(() => undefined);
    }
    await fs.promises.rm(getEpisodeVideoStagingPath(episodeId), { force: true }).catch(() => undefined);

    episodeRepository.delete(episodeId);
    await cleanupTrailerCandidateFiles();
    queueCoverMosaicRefresh();
    res.json({ episodeId, message: "Episode deleted" });
  } catch (error) {
    next(error);
  }
});
