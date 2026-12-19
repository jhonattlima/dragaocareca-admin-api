import fs from "node:fs";
import path from "node:path";
import { config } from "../config/env";
import { episodeRepository, type EpisodeRow } from "../database/repositories/episode.repository";
import { withEpisodeSourceMutationLock } from "./episode-source-mutation-lock.service";

export type EpisodeMediaKind = "audio" | "trailer" | "trailerVideo" | "cover" | "coverLow" | "transcript";
type PersistedEpisodeMediaKind = Exclude<EpisodeMediaKind, "transcript">;
type LegacyEpisodeMediaKind = Exclude<PersistedEpisodeMediaKind, "trailerVideo">;

const kindFileName = (episodeId: number, kind: EpisodeMediaKind): string => {
  switch (kind) {
    case "audio":
      return "audio.mp3";
    case "trailer":
      return "trailer.mp3";
    case "trailerVideo":
      return "trailer.mp4";
    case "cover":
      return "cover.jpeg";
    case "coverLow":
      return "cover_low.webp";
    case "transcript":
      return "transcript.txt";
  }
};

const legacyMediaDirectories: Record<LegacyEpisodeMediaKind, string> = {
  audio: path.resolve(config.media.storageRoot, "episodes"),
  trailer: path.resolve(config.media.storageRoot, "trailers"),
  cover: path.resolve(config.media.storageRoot, "images"),
  coverLow: path.resolve(config.media.storageRoot, "images", "low"),
};

const legacyFileName = (episodeId: number, kind: LegacyEpisodeMediaKind): string => {
  switch (kind) {
    case "audio":
      return `episode_${episodeId}.mp3`;
    case "trailer":
      return `trailer_${episodeId}.mp3`;
    case "cover":
      return `episode_${episodeId}.jpeg`;
    case "coverLow":
      return `episode_${episodeId}.webp`;
  }
};

export const getEpisodeMediaRelativePath = (episodeId: number, kind: EpisodeMediaKind): string =>
  path.posix.join("episodes", String(episodeId), kindFileName(episodeId, kind));

export const getEpisodeMediaDirectory = (episodeId: number): string =>
  path.resolve(config.media.storageRoot, "episodes", String(episodeId));

export const getEpisodeMediaStagingDirectory = (episodeId: number): string =>
  path.resolve(config.media.episodesStagingDir, String(episodeId));

export const getEpisodeMediaBackupDirectory = (episodeId: number): string =>
  path.resolve(config.media.backupEpisodesDir, String(episodeId));

export const getEpisodeMediaDraftTranscriptPath = (episodeId: number): string =>
  path.join(getEpisodeMediaStagingDirectory(episodeId), "transcript.txt");

export const getEpisodeMediaDraftTranscriptionStatePath = (episodeId: number): string =>
  path.join(getEpisodeMediaStagingDirectory(episodeId), "transcript.state.json");

export const getEpisodeMediaDraftSummaryPath = (episodeId: number): string =>
  path.join(getEpisodeMediaStagingDirectory(episodeId), "summary.txt");

export const getEpisodeMediaDraftStatePath = (episodeId: number): string =>
  path.join(getEpisodeMediaStagingDirectory(episodeId), "episode.state.json");

export const getEpisodeMediaLegacyDraftTranscriptionStatePath = (episodeId: number): string =>
  path.join(getEpisodeMediaStagingDirectory(episodeId), "transcript.state.json");

export const getEpisodeMediaSummaryPath = (episodeId: number): string =>
  path.resolve(getEpisodeMediaDirectory(episodeId), "summary.txt");

export const getEpisodeMediaSummaryRelativePath = (episodeId: number): string =>
  path.posix.join("episodes", String(episodeId), "summary.txt");

export const getEpisodeMediaFinalPath = (episodeId: number, kind: EpisodeMediaKind): string =>
  path.resolve(getEpisodeMediaDirectory(episodeId), kindFileName(episodeId, kind));

export const getEpisodeMediaStagingPath = (episodeId: number, kind: PersistedEpisodeMediaKind): string =>
  path.join(getEpisodeMediaStagingDirectory(episodeId), kindFileName(episodeId, kind));

export const getEpisodeVideoStagingPath = (episodeId: number): string =>
  path.join(getEpisodeMediaStagingDirectory(episodeId), "episode_video.mp4");

export const getEpisodeVideoFinalPath = (episodeId: number, fileName: string): string =>
  path.resolve(getEpisodeMediaDirectory(episodeId), path.basename(fileName));

export const getEpisodeVideoRelativePath = (episodeId: number, fileName: string): string =>
  path.posix.join("episodes", String(episodeId), path.basename(fileName));

export const cleanupEpisodeMediaStaging = async (episodeId: number): Promise<void> => {
  await fs.promises.rm(getEpisodeMediaStagingDirectory(episodeId), { recursive: true, force: true });
};

export const getEpisodeMediaBackupPath = (episodeId: number, kind: PersistedEpisodeMediaKind): string =>
  path.join(getEpisodeMediaBackupDirectory(episodeId), kindFileName(episodeId, kind));

const ensureParentDir = async (filePath: string): Promise<void> => {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
};

export const moveFile = async (sourcePath: string, targetPath: string): Promise<void> => {
  await fs.promises.rm(targetPath, { force: true }).catch(() => undefined);
  await ensureParentDir(targetPath);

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

export const findExistingEpisodeMediaPath = async (
  episodeId: number,
  kind: EpisodeMediaKind,
  currentFileName?: string | null
): Promise<string | null> => {
  const candidates: string[] = [];

  if (currentFileName) {
    candidates.push(path.isAbsolute(currentFileName) ? currentFileName : path.resolve(config.media.storageRoot, currentFileName));
  }

  if (kind !== "transcript") {
    // A previous cover WebP upload used a staging filename that did not match
    // getEpisodeMediaStagingPath(). Prefer staged cover files so a restart can
    // finalize interrupted replacements instead of leaving a broken DB URL.
    if (kind === "coverLow") {
      candidates.push(getEpisodeMediaStagingPath(episodeId, kind));
      candidates.push(path.join(getEpisodeMediaStagingDirectory(episodeId), "cover.webp"));
    }
    candidates.push(getEpisodeMediaFinalPath(episodeId, kind));
    if (kind === "audio") {
      candidates.push(getEpisodeMediaStagingPath(episodeId, kind));
    }
    if (kind !== "trailerVideo") {
      candidates.push(path.join(legacyMediaDirectories[kind], legacyFileName(episodeId, kind)));
    }
  } else {
    candidates.push(getEpisodeMediaDraftTranscriptPath(episodeId));
    candidates.push(getEpisodeMediaFinalPath(episodeId, kind));
    candidates.push(path.join(config.media.episodesDir, `episode_${episodeId}.txt`));
    candidates.push(path.join(config.media.episodesDir, `${episodeId}.txt`));
  }

  for (const candidate of candidates) {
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

export const episodeMediaFieldForKind = (kind: PersistedEpisodeMediaKind): "fileName" | "trailerFileName" | "trailerVideoFileName" | "coverFileName" | "coverLowFileName" => {
  switch (kind) {
    case "audio":
      return "fileName";
    case "trailer":
      return "trailerFileName";
    case "trailerVideo":
      return "trailerVideoFileName";
    case "cover":
      return "coverFileName";
    case "coverLow":
      return "coverLowFileName";
  }
};

export const migrateEpisodeMediaLayout = async (): Promise<{ episodesProcessed: number; filesMoved: number }> => {
  const episodes = episodeRepository.listAll();
  let filesMoved = 0;

  for (const episode of episodes) {
    await withEpisodeSourceMutationLock(episode.episodeId, async () => {
    const updates: Partial<Record<"fileName" | "trailerFileName" | "trailerVideoFileName" | "coverFileName" | "coverLowFileName" | "transcriptFileName", string | null>> = {};

    const mediaKinds: Array<{ kind: PersistedEpisodeMediaKind; field: "fileName" | "trailerFileName" | "trailerVideoFileName" | "coverFileName" | "coverLowFileName" }> = [
      { kind: "audio", field: "fileName" },
      { kind: "trailer", field: "trailerFileName" },
      { kind: "trailerVideo", field: "trailerVideoFileName" },
      { kind: "cover", field: "coverFileName" },
      { kind: "coverLow", field: "coverLowFileName" },
    ];

    for (const { kind, field } of mediaKinds) {
      const finalPath = getEpisodeMediaFinalPath(episode.episodeId, kind);
      const storedFileName = (episode as any)[field] as string | undefined;
      const currentPath = await findExistingEpisodeMediaPath(episode.episodeId, kind, storedFileName);

      if (!currentPath) {
        continue;
      }

      if (currentPath !== finalPath) {
        await moveFile(currentPath, finalPath);
        filesMoved += 1;
      }

      const nextFileName = getEpisodeMediaRelativePath(episode.episodeId, kind);
      if (storedFileName !== nextFileName) {
        updates[field] = nextFileName;
      }
    }

    const transcriptCurrent = await findExistingEpisodeMediaPath(episode.episodeId, "transcript", episode.transcriptFileName ?? null);
    if (transcriptCurrent) {
      const transcriptFinal = getEpisodeMediaFinalPath(episode.episodeId, "transcript");
      if (transcriptCurrent !== transcriptFinal) {
        await moveFile(transcriptCurrent, transcriptFinal);
        filesMoved += 1;
      }

      const nextTranscriptName = getEpisodeMediaRelativePath(episode.episodeId, "transcript");
      if (episode.transcriptFileName !== nextTranscriptName) {
        updates.transcriptFileName = nextTranscriptName;
      }
    }

    if (Object.keys(updates).length > 0) {
      episodeRepository.updateMedia(episode.episodeId, {
        fileName: updates.fileName ?? undefined,
        trailerFileName: updates.trailerFileName ?? undefined,
        trailerVideoFileName: updates.trailerVideoFileName ?? undefined,
        coverFileName: updates.coverFileName ?? undefined,
        coverLowFileName: updates.coverLowFileName ?? undefined,
      });

      if (updates.transcriptFileName) {
        episodeRepository.markTranscriptionDone(episode.episodeId, updates.transcriptFileName);
      }
    }
    });
  }

  return {
    episodesProcessed: episodes.length,
    filesMoved,
  };
};
