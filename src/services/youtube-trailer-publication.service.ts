import { createHash, randomUUID } from "node:crypto";
import { episodeRepository } from "../database/repositories/episode.repository";
import { episodePublicationRepository } from "../database/repositories/episode-publication.repository";
import {
  youtubeTrailerJobRepository,
  type YoutubeTrailerJobRow,
  type YoutubeTrailerPublicationLease,
  type YoutubeTrailerSource,
} from "../database/repositories/youtube-trailer-job.repository";
import {
  createLiveYoutubeTrailerUploadProvider,
  type YoutubeTrailerUploadProvider,
  type YoutubeTrailerVideoRecord,
} from "./youtube-trailer-upload.provider";
import { fingerprintYoutubeTrailerSource } from "./youtube-trailer-job.service";
import { retainEpisodeTrailerVersions } from "./episode-trailer-retention.service";

export type YoutubeTrailerPublicationInput = { title: string; hashtags: string[] };
export type YoutubeTrailerPublicationDto = {
  jobId: string;
  episodeId: number;
  status: YoutubeTrailerJobRow["publicationStatus"];
  url: string | null;
  cleanup: { status: YoutubeTrailerJobRow["retentionStatus"]; error: string | null };
  error: { category: string | null; occurredAt: string | null };
};

const invalidMetadata = (message: string): Error & { category: string } => Object.assign(new Error(message), { category: "validation" });
const sourceOf = (job: YoutubeTrailerJobRow): YoutubeTrailerSource => ({ episodeId: job.episodeId, sourceFileName: job.sourceFileName, sourceSha256: job.sourceSha256, sourceBytes: job.sourceBytes });
const leaseOf = (job: YoutubeTrailerJobRow): YoutubeTrailerPublicationLease => ({ ...sourceOf(job), jobId: job.jobId, revision: job.revision, leaseId: job.publicationLeaseId! });

export const assembleYoutubeTrailerTitle = (input: YoutubeTrailerPublicationInput): string => {
  if (typeof input.title !== "string" || !input.title.trim() || /[<>\u0000-\u001F\u007F]/u.test(input.title)) throw invalidMetadata("Trailer title is invalid.");
  if (!Array.isArray(input.hashtags) || input.hashtags.some((tag) => typeof tag !== "string" || !/^#[\p{L}\p{N}_-]+$/u.test(tag.trim()))) throw invalidMetadata("Trailer hashtags are invalid.");
  if (input.hashtags.length > 3) throw invalidMetadata("Trailer hashtags are limited to three values.");
  const hashtags = input.hashtags.map((tag) => tag.trim());
  if (new Set(hashtags.map((tag) => tag.normalize("NFKC").toLocaleLowerCase("en-US"))).size !== hashtags.length) throw invalidMetadata("Trailer hashtags must be unique.");
  const suffix = hashtags.join(" ");
  const availableTitleCodePoints = 100 - [...suffix].length - (suffix ? 1 : 0);
  if (availableTitleCodePoints < 1) throw invalidMetadata("Trailer hashtags leave no room for a title.");
  // Episode titles are canonical feed data and may be longer than YouTube's
  // 100-character title limit once the selected hashtags are appended. Keep
  // the operator-selected hashtags and trim only the title prefix, rather
  // than allowing a durable publication job to fail after the episode saves.
  const titlePrefix = [...input.title.trim()].slice(0, availableTitleCodePoints).join("").trimEnd();
  if (!titlePrefix) throw invalidMetadata("Trailer title is invalid.");
  const title = `${titlePrefix} ${suffix}`.trim();
  return title;
};

const dto = (job: YoutubeTrailerJobRow): YoutubeTrailerPublicationDto => ({
  jobId: job.jobId,
  episodeId: job.episodeId,
  status: job.publicationStatus,
  url: job.canonicalUrl,
  cleanup: { status: job.retentionStatus, error: job.retentionErrorMessage },
  error: { category: job.errorCategory ?? (job.publicationStatus === "failed" ? "retryable" : null), occurredAt: job.errorAt ?? (job.publicationStatus === "failed" ? job.updatedAt : null) },
});

const providerMethod = <K extends keyof YoutubeTrailerUploadProvider>(provider: YoutubeTrailerUploadProvider, method: K): NonNullable<YoutubeTrailerUploadProvider[K]> => {
  const value = provider[method];
  if (typeof value !== "function") throw new Error("YouTube publication provider operation is unavailable.");
  return value.bind(provider) as NonNullable<YoutubeTrailerUploadProvider[K]>;
};

const persist = (lease: YoutubeTrailerPublicationLease, update: Parameters<typeof youtubeTrailerJobRepository.updatePublication>[1]): YoutubeTrailerJobRow => {
  const row = youtubeTrailerJobRepository.updatePublication(lease, update);
  if (!row) throw new Error("Trailer publication source changed during publication.");
  return row;
};

const retireYoutubePredecessor = async (episodeId: number, jobId: string, provider: YoutubeTrailerUploadProvider): Promise<void> => {
  const replacement = episodePublicationRepository.claimYoutubePredecessorRetirement(episodeId, jobId);
  if (!replacement?.predecessor) return;
  try {
    const deleteVideo = providerMethod(provider, "deleteVideo") as (providerVideoId: string) => Promise<void>;
    await deleteVideo(replacement.predecessor.remoteId);
    episodePublicationRepository.finishYoutubePredecessorRetirement({ episodeId, jobId, status: "complete" });
  } catch {
    episodePublicationRepository.finishYoutubePredecessorRetirement({
      episodeId,
      jobId,
      status: "retirement_retryable_error",
      error: "YouTube predecessor retirement failed; retry the explicit publication action.",
    });
  }
};

const failure = (lease: YoutubeTrailerPublicationLease, category: string, message: string): YoutubeTrailerPublicationDto => {
  const row = youtubeTrailerJobRepository.updatePublication(lease, {
    errorCategory: category,
    errorMessage: message,
    errorAt: new Date().toISOString(),
    publicationStatus: "failed",
    retentionStatus: "not_started",
  });
  if (!row) throw new Error("Trailer publication source changed during failure recovery.");
  return { ...dto(row), error: { category, occurredAt: row.errorAt } };
};

export const publishYoutubeTrailer = async (
  episodeId: number,
  jobId: string,
  input: YoutubeTrailerPublicationInput,
  provider: YoutubeTrailerUploadProvider = createLiveYoutubeTrailerUploadProvider()
): Promise<YoutubeTrailerPublicationDto> => {
  const title = assembleYoutubeTrailerTitle(input);
  const episode = episodeRepository.findByEpisodeId(episodeId);
  const initial = youtubeTrailerJobRepository.findByJobId(episodeId, jobId);
  if (!episode || !initial || initial.status !== "ready" || !initial.providerVideoId) throw new Error("Ready trailer publication job was not found.");
  const current = await fingerprintYoutubeTrailerSource(episodeId);
  if (JSON.stringify(sourceOf(initial)) !== JSON.stringify(current)) throw new Error("Trailer publication source is stale.");
  const getVideo = providerMethod(provider, "getVideo") as (id: string) => Promise<YoutubeTrailerVideoRecord>;
  const updateMetadata = providerMethod(provider, "updateMetadata") as (id: string, metadata: { title: string; description: string; categoryId?: string }) => Promise<YoutubeTrailerVideoRecord>;
  if (initial.publicationStatus === "public_confirmed" && initial.canonicalUrl) {
    const currentVideo = await getVideo(initial.providerVideoId);
    if (currentVideo.privacyStatus !== "public") throw new Error("YouTube public trailer could not be confirmed.");
    if (currentVideo.title !== title || currentVideo.description !== episode.summary) {
      const accepted = await updateMetadata(initial.providerVideoId, { title, description: episode.summary, categoryId: currentVideo.categoryId ?? undefined });
      if (accepted.privacyStatus !== "public") throw new Error("YouTube public trailer metadata update could not be confirmed.");
    }
    await retireYoutubePredecessor(episodeId, jobId, provider);
    if (initial.retentionStatus !== "complete") {
      const cleanup = await retainEpisodeTrailerVersions(episodeId);
      const cleanupRow = youtubeTrailerJobRepository.updatePublication(
        { ...sourceOf(initial), jobId, revision: initial.revision, leaseId: initial.publicationLeaseId ?? "" },
        cleanup.status === "complete"
          ? { retentionStatus: "complete", retentionErrorCategory: null, retentionErrorMessage: null, retentionErrorAt: null }
          : { retentionStatus: "retryable-error", retentionErrorCategory: cleanup.errorCategory, retentionErrorMessage: cleanup.errorMessage, retentionErrorAt: new Date().toISOString() }
      );
      return dto(cleanupRow ?? initial);
    }
    return dto(initial);
  }
  const claimed = youtubeTrailerJobRepository.claimPublication(sourceOf(initial), jobId, initial.revision, randomUUID());
  if (!claimed || !claimed.publicationLeaseId) return dto(youtubeTrailerJobRepository.findByJobId(episodeId, jobId) ?? initial);
  let publicationLease = leaseOf(claimed);
  try {
    const findPlaylist = providerMethod(provider, "findPlaylistMembership") as (id: string) => Promise<unknown>;
    const insertPlaylist = providerMethod(provider, "insertPlaylistItem") as (id: string) => Promise<unknown>;
    const publishVideo = providerMethod(provider, "publishVideo") as (id: string) => Promise<YoutubeTrailerVideoRecord>;
    const providerId = claimed.providerVideoId!;
    const privateReady = await getVideo(providerId);
    const providerMetadata = { title, description: episode.summary, categoryId: privateReady.categoryId ?? undefined };
    const providerMetadataJson = JSON.stringify(providerMetadata);
    const metadataDigest = createHash("sha256").update(providerMetadataJson).digest("hex");
    const metadataSnapshotJson = JSON.stringify({ title, summary: episode.summary, hashtags: input.hashtags, description: providerMetadata.description, categoryId: providerMetadata.categoryId });
    const confirmPublicPublication = async (): Promise<YoutubeTrailerPublicationDto> => {
      const url = `https://www.youtube.com/watch?v=${providerId}`;
      const confirmed = persist(publicationLease, { publicationStatus: "public_confirmed", publicConfirmedAt: new Date().toISOString(), canonicalUrl: url });
      episodeRepository.updateYoutubePublication(episodeId, url, "synced");
      await retireYoutubePredecessor(episodeId, jobId, provider);
      const cleanup = await retainEpisodeTrailerVersions(episodeId);
      const final = youtubeTrailerJobRepository.updatePublication(
        { ...publicationLease, revision: confirmed.revision },
        cleanup.status === "complete"
          ? { retentionStatus: "complete", retentionErrorCategory: null, retentionErrorMessage: null, retentionErrorAt: null }
          : { retentionStatus: "retryable-error", retentionErrorCategory: cleanup.errorCategory, retentionErrorMessage: cleanup.errorMessage, retentionErrorAt: new Date().toISOString() }
      );
      return dto(final ?? confirmed);
    };

    // A previous request may have reached YouTube but lost the response before
    // the local public-confirmed boundary was persisted. Reconcile that public
    // video in place instead of treating it as an invalid private upload.
    if (privateReady.privacyStatus === "public") {
      if (privateReady.title !== title || privateReady.description !== episode.summary) {
        const accepted = await updateMetadata(providerId, providerMetadata);
        if (accepted.privacyStatus !== "public") return failure(publicationLease, "retryable", "YouTube public trailer metadata update could not be confirmed.");
      }
      const metadataAccepted = persist(publicationLease, { publicationStatus: "metadata_accepted", metadataSnapshotJson, metadataDigest, metadataAcceptedAt: new Date().toISOString() });
      publicationLease = { ...publicationLease, revision: metadataAccepted.revision };
      let membership = await findPlaylist(providerId);
      if (!membership) membership = await insertPlaylist(providerId);
      const playlistConfirmed = persist(publicationLease, { publicationStatus: "playlist_confirmed", playlistMembershipConfirmedAt: new Date().toISOString() });
      publicationLease = { ...publicationLease, revision: playlistConfirmed.revision };
      return confirmPublicPublication();
    }
    if (privateReady.privacyStatus !== "private" || privateReady.uploadStatus === "failed" || privateReady.processingStatus === "processing") return failure(publicationLease, "retryable", "YouTube trailer is not privately ready for publication.");
    if (claimed.metadataDigest !== metadataDigest) {
      const accepted = await updateMetadata(providerId, providerMetadata);
      if (accepted.privacyStatus !== "private") return failure(publicationLease, "retryable", "YouTube trailer became public before playlist confirmation.");
      const metadataAccepted = persist(publicationLease, { publicationStatus: "metadata_accepted", metadataSnapshotJson, metadataDigest, metadataAcceptedAt: new Date().toISOString() });
      publicationLease = { ...publicationLease, revision: metadataAccepted.revision };
    }
    let membership = await findPlaylist(providerId);
    if (!membership) {
      // YouTube may take a few seconds to make a newly inserted playlist item
      // visible to a subsequent list request. The validated insert response is
      // already durable provider confirmation; do not reject it because of
      // that eventual-consistency window.
      membership = await insertPlaylist(providerId);
    }
    const playlistConfirmed = persist(publicationLease, { publicationStatus: "playlist_confirmed", playlistMembershipConfirmedAt: new Date().toISOString() });
    publicationLease = { ...publicationLease, revision: playlistConfirmed.revision };
    const privateConfirmed = await getVideo(providerId);
    if (privateConfirmed.privacyStatus !== "private") return failure(publicationLease, "retryable", "YouTube trailer privacy could not be confirmed before publication.");
    const published = await publishVideo(providerId);
    // The update response is the provider's durable acknowledgement. A list
    // request immediately afterwards can briefly return stale privacy data.
    if (published.privacyStatus !== "public") return failure(publicationLease, "retryable", "YouTube public publication was not confirmed.");
    return confirmPublicPublication();
  } catch (error) {
    const category = typeof error === "object" && error && "category" in error ? String((error as { category: unknown }).category) : "retryable";
    return failure(publicationLease, category, error instanceof Error ? error.message : "Trailer publication failed.");
  }
};
