import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import type { TrailerTimedWord } from "./trailer-render-profile.service";

export const TRAILER_CAPTION_PROVIDER = "groq" as const;
export const TRAILER_CAPTION_CONTRACT_VERSION = "groq-verbose-json-word-timestamps/trailer-ms-v2" as const;
export const TRAILER_CAPTION_REVIEW_VERSION = "groq-preview-sync-review/v1" as const;

export type TrailerCaptionAlignmentResult = {
  status: "aligned" | "unavailable";
  reason: "aligned" | "transcript_unavailable" | "alignment_failed";
  provider?: string;
  contractVersion?: string;
  audioSha256?: string;
  transcriptSha256?: string;
  modelId?: string;
  profileId?: string;
  profileRevision?: number;
  words?: TrailerTimedWord[];
};

export type TrailerCaptionReviewSample = {
  sampleId: string;
  sourceAudioSha256: string;
  outputVideoSha256: string;
  durationSeconds: number;
  approved: true;
};

export type TrailerCaptionReviewEvidence = {
  reviewVersion: typeof TRAILER_CAPTION_REVIEW_VERSION;
  provider: typeof TRAILER_CAPTION_PROVIDER;
  modelId: string;
  contractVersion: typeof TRAILER_CAPTION_CONTRACT_VERSION;
  reviewSetId: string;
  reviewSetSha256: string;
  sampleCount: number;
  samples: TrailerCaptionReviewSample[];
  scope: "visual_and_synchronization";
  reviewer: string;
  reviewedAt: string;
  approved: true;
};

export type TrailerCaptionCapacityEvidence = {
  provider: typeof TRAILER_CAPTION_PROVIDER;
  modelId: string;
  contractVersion: typeof TRAILER_CAPTION_CONTRACT_VERSION;
  runtimeImageDigest: string;
  measuredAt: string;
  maxPeakMemoryBytes: number;
  memoryLimitBytes: number;
  swapPeakBytes: number;
  oomEvents: 0;
  maxDurationSeconds: number;
  maxConcurrentJobs: 1;
  outputValidated: true;
  approved: true;
};

export type TrailerCaptionEvidenceBundle = {
  schemaVersion: 2;
  review: TrailerCaptionReviewEvidence;
  capacity: TrailerCaptionCapacityEvidence;
};

export type TrailerCaptionQualityMetrics = {
  transcriptTokenCount: number;
  cueTokenCount: number;
  cueMonotonic: boolean;
  cueNonOverlapping: boolean;
  cueWithinDuration: boolean;
  cuePositiveDuration: boolean;
  eligible: boolean;
  reason: string;
};

const sha256Pattern = /^[a-f0-9]{64}$/iu;
const imageDigestPattern = /^sha256:[a-f0-9]{64}$/iu;
const tokens = (text: string): string[] => text
  .split(/\r?\n/u)
  .map((line) => line.replace(/^\s*(?:\d{1,3}:[0-5]\d|\d{1,2}:\d{1,2}:[0-5]\d)(?:[.,]\d{1,3})?\s+/u, ""))
  .join(" ")
  .normalize("NFC")
  .toLocaleLowerCase("pt-BR")
  .match(/[\p{L}\p{N}]+/gu) ?? [];

const isFinitePositive = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;
const isFiniteNonNegative = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

const canonicalReviewSet = (review: Pick<TrailerCaptionReviewEvidence,
  "reviewVersion" | "provider" | "modelId" | "contractVersion" | "reviewSetId" | "sampleCount" | "samples" | "scope">): string => JSON.stringify({
  reviewVersion: review.reviewVersion,
  provider: review.provider,
  modelId: review.modelId,
  contractVersion: review.contractVersion,
  reviewSetId: review.reviewSetId,
  sampleCount: review.sampleCount,
  scope: review.scope,
  samples: [...review.samples]
    .sort((left, right) => left.sampleId.localeCompare(right.sampleId))
    .map(({ sampleId, sourceAudioSha256, outputVideoSha256, durationSeconds, approved }) => ({
      sampleId, sourceAudioSha256, outputVideoSha256, durationSeconds, approved,
    })),
});

export const computeTrailerCaptionReviewSetSha256 = (review: Pick<TrailerCaptionReviewEvidence,
  "reviewVersion" | "provider" | "modelId" | "contractVersion" | "reviewSetId" | "sampleCount" | "samples" | "scope">): string =>
  createHash("sha256").update(canonicalReviewSet(review)).digest("hex");

const validReview = (value: unknown): value is TrailerCaptionReviewEvidence => {
  if (!value || typeof value !== "object") return false;
  const review = value as Partial<TrailerCaptionReviewEvidence>;
  const samples = review.samples;
  if (review.reviewVersion !== TRAILER_CAPTION_REVIEW_VERSION || review.provider !== TRAILER_CAPTION_PROVIDER ||
    review.contractVersion !== TRAILER_CAPTION_CONTRACT_VERSION || typeof review.modelId !== "string" || !review.modelId.trim() ||
    typeof review.reviewSetId !== "string" || !review.reviewSetId.trim() || review.scope !== "visual_and_synchronization" ||
    typeof review.reviewer !== "string" || !review.reviewer.trim() || !Number.isFinite(Date.parse(review.reviewedAt ?? "")) ||
    review.approved !== true || !Array.isArray(samples) || samples.length < 3 || review.sampleCount !== samples.length ||
    typeof review.reviewSetSha256 !== "string" || !sha256Pattern.test(review.reviewSetSha256)) return false;

  const ids = new Set<string>();
  for (const sample of samples) {
    if (!sample || typeof sample.sampleId !== "string" || !sample.sampleId.trim() || ids.has(sample.sampleId) ||
      typeof sample.sourceAudioSha256 !== "string" || !sha256Pattern.test(sample.sourceAudioSha256) ||
      typeof sample.outputVideoSha256 !== "string" || !sha256Pattern.test(sample.outputVideoSha256) ||
      !isFinitePositive(sample.durationSeconds) || sample.approved !== true) return false;
    ids.add(sample.sampleId);
  }
  return computeTrailerCaptionReviewSetSha256(review as TrailerCaptionReviewEvidence) === review.reviewSetSha256;
};

const validCapacity = (value: unknown): value is TrailerCaptionCapacityEvidence => {
  if (!value || typeof value !== "object") return false;
  const capacity = value as Partial<TrailerCaptionCapacityEvidence>;
  return capacity.provider === TRAILER_CAPTION_PROVIDER && capacity.contractVersion === TRAILER_CAPTION_CONTRACT_VERSION &&
    typeof capacity.modelId === "string" && Boolean(capacity.modelId.trim()) &&
    typeof capacity.runtimeImageDigest === "string" && imageDigestPattern.test(capacity.runtimeImageDigest) &&
    Number.isFinite(Date.parse(capacity.measuredAt ?? "")) && isFinitePositive(capacity.maxPeakMemoryBytes) &&
    isFinitePositive(capacity.memoryLimitBytes) && capacity.maxPeakMemoryBytes <= capacity.memoryLimitBytes &&
    isFiniteNonNegative(capacity.swapPeakBytes) && capacity.swapPeakBytes === 0 && capacity.oomEvents === 0 &&
    isFinitePositive(capacity.maxDurationSeconds) && capacity.maxConcurrentJobs === 1 &&
    capacity.outputValidated === true && capacity.approved === true;
};

/** Missing, malformed, or legacy quantitative bundles fail closed to waveform-only output. */
export const parseTrailerCaptionEvidence = (value: unknown): TrailerCaptionEvidenceBundle | null => {
  if (!value || typeof value !== "object") return null;
  const bundle = value as Partial<TrailerCaptionEvidenceBundle>;
  if (bundle.schemaVersion !== 2 || !validReview(bundle.review) || !validCapacity(bundle.capacity)) return null;
  if (bundle.review.modelId !== bundle.capacity.modelId ||
    Math.max(...bundle.review.samples.map((sample) => sample.durationSeconds)) > bundle.capacity.maxDurationSeconds) return null;
  return bundle as TrailerCaptionEvidenceBundle;
};

export const loadTrailerCaptionEvidence = async (filePath: string): Promise<TrailerCaptionEvidenceBundle | null> => {
  if (!filePath.trim()) return null;
  try {
    const stat = await fs.lstat(filePath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128_000 || (stat.mode & 0o022) !== 0) return null;
    return parseTrailerCaptionEvidence(JSON.parse(await fs.readFile(filePath, "utf8")) as unknown);
  } catch {
    return null;
  }
};

/**
 * Decide whether timed captions can be rendered from approved sample provenance,
 * measured serial capacity, and structural timestamp validity. Lexical errors
 * are not compared to invented thresholds; the operator edits the transcript
 * and reviews the staged preview before the explicit YouTube upload.
 */
export const evaluateGroqTrailerCaptionQuality = (input: {
  transcript: string;
  cues: ReadonlyArray<TrailerTimedWord>;
  durationSeconds: number;
  provider: string | null;
  modelId: string | null;
  contractVersion: string | null;
  runtimeImageDigest: string;
  review: TrailerCaptionReviewEvidence | null;
  capacity: TrailerCaptionCapacityEvidence | null;
}): TrailerCaptionQualityMetrics => {
  const expected = tokens(input.transcript);
  const actual = input.cues.flatMap((cue) => tokens(cue.text));
  const cuePositiveDuration = input.cues.every((cue) => Number.isFinite(cue.startSeconds) && Number.isFinite(cue.endSeconds) && cue.endSeconds > cue.startSeconds);
  const cueMonotonic = input.cues.every((cue, index) => index === 0 || cue.startSeconds >= input.cues[index - 1].startSeconds);
  const cueNonOverlapping = input.cues.every((cue, index) => index === 0 || cue.startSeconds >= input.cues[index - 1].endSeconds);
  const cueWithinDuration = Number.isFinite(input.durationSeconds) && input.durationSeconds > 0 && input.cues.every((cue) => cue.startSeconds >= 0 && cue.endSeconds <= input.durationSeconds);
  const review = input.review;
  const capacity = input.capacity;
  let reason = "calibration_unavailable";
  let eligible = false;
  if (!review || !validReview(review) || !capacity || !validCapacity(capacity)) {
    reason = "calibration_unavailable";
  } else if (
    input.provider !== TRAILER_CAPTION_PROVIDER || input.modelId !== review.modelId ||
    input.contractVersion !== TRAILER_CAPTION_CONTRACT_VERSION || review.contractVersion !== input.contractVersion
  ) {
    reason = "transcription_provenance_mismatch";
  } else if (
    capacity.modelId !== review.modelId || capacity.runtimeImageDigest !== input.runtimeImageDigest ||
    input.durationSeconds > capacity.maxDurationSeconds
  ) {
    reason = "capacity_unavailable";
  } else if (!expected.length || !actual.length || !input.cues.length) {
    reason = "cue_coverage_insufficient";
  } else if (!cuePositiveDuration || !cueMonotonic || !cueNonOverlapping || !cueWithinDuration) {
    reason = "invalid_cue_timing";
  } else {
    eligible = true;
    reason = "eligible_for_preview";
  }
  return {
    transcriptTokenCount: expected.length,
    cueTokenCount: actual.length,
    cueMonotonic,
    cueNonOverlapping,
    cueWithinDuration,
    cuePositiveDuration,
    eligible,
    reason,
  };
};
