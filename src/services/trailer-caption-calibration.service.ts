import fs from "node:fs/promises";
import type { TrailerTimedWord } from "./trailer-render-profile.service";

export const TRAILER_CAPTION_PROVIDER = "groq" as const;
export const TRAILER_CAPTION_CONTRACT_VERSION = "groq-verbose-json-word-timestamps/trailer-ms-v2" as const;
export const TRAILER_CAPTION_METRIC_VERSION = "groq-phrase-caption-metrics/v1" as const;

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

export type TrailerCaptionCalibration = {
  schemaVersion: 1;
  metricVersion: typeof TRAILER_CAPTION_METRIC_VERSION;
  calibrationId: string;
  provider: typeof TRAILER_CAPTION_PROVIDER;
  modelId: string;
  contractVersion: typeof TRAILER_CAPTION_CONTRACT_VERSION;
  referenceSetId: string;
  referenceSetSha256: string;
  sampleCount: number;
  humanReviewed: true;
  reviewer: string;
  reviewedAt: string;
  observed: {
    wer: number;
    coverage: number;
    onsetMaeSeconds: number;
    onsetP95Seconds: number;
    offsetMaeSeconds: number;
    offsetP95Seconds: number;
  };
  thresholds: {
    werMax: number;
    coverageMin: number;
    onsetMaeMaxSeconds: number;
    onsetP95MaxSeconds: number;
    offsetMaeMaxSeconds: number;
    offsetP95MaxSeconds: number;
  };
  approved: true;
};

export type TrailerCaptionCapacityEvidence = {
  provider: typeof TRAILER_CAPTION_PROVIDER;
  modelId: string;
  contractVersion: typeof TRAILER_CAPTION_CONTRACT_VERSION;
  runtimeImageDigest: string;
  measuredAt: string;
  maxPeakMemoryBytes: number;
  maxDurationSeconds: number;
  maxInputBytes: number;
  maxConcurrentJobs: number;
  approved: true;
};

export type TrailerCaptionEvidenceBundle = {
  schemaVersion: 1;
  calibration: TrailerCaptionCalibration;
  capacity: TrailerCaptionCapacityEvidence;
};

export type TrailerCaptionQualityMetrics = {
  metricVersion: typeof TRAILER_CAPTION_METRIC_VERSION;
  transcriptTokenCount: number;
  cueTokenCount: number;
  coverage: number;
  wordErrorRate: number;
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

const wordErrorRate = (expected: string[], actual: string[]): number => {
  if (!expected.length) return actual.length ? 1 : 0;
  let previous = Array.from({ length: actual.length + 1 }, (_, index) => index);
  for (let row = 1; row <= expected.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= actual.length; column += 1) {
      current[column] = Math.min(
        current[column - 1] + 1,
        previous[column] + 1,
        previous[column - 1] + (expected[row - 1] === actual[column - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[actual.length] / expected.length;
};

const isFinitePositive = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;
const isFiniteNonNegative = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const isUnitInterval = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;

const validCalibration = (value: unknown): value is TrailerCaptionCalibration => {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<TrailerCaptionCalibration>;
  const observed = item.observed;
  const thresholds = item.thresholds;
  return item.schemaVersion === 1 && item.metricVersion === TRAILER_CAPTION_METRIC_VERSION &&
    item.provider === TRAILER_CAPTION_PROVIDER && item.contractVersion === TRAILER_CAPTION_CONTRACT_VERSION &&
    typeof item.calibrationId === "string" && Boolean(item.calibrationId.trim()) &&
    typeof item.modelId === "string" && Boolean(item.modelId.trim()) &&
    typeof item.referenceSetId === "string" && Boolean(item.referenceSetId.trim()) &&
    typeof item.referenceSetSha256 === "string" && sha256Pattern.test(item.referenceSetSha256) &&
    Number.isSafeInteger(item.sampleCount) && Number(item.sampleCount) > 0 && item.humanReviewed === true &&
    typeof item.reviewer === "string" && Boolean(item.reviewer.trim()) && Number.isFinite(Date.parse(item.reviewedAt ?? "")) &&
    item.approved === true && Boolean(observed) && isUnitInterval(observed?.wer) && isUnitInterval(observed?.coverage) &&
    isFiniteNonNegative(observed?.onsetMaeSeconds) && isFiniteNonNegative(observed?.onsetP95Seconds) &&
    isFiniteNonNegative(observed?.offsetMaeSeconds) && isFiniteNonNegative(observed?.offsetP95Seconds) &&
    Boolean(thresholds) && isUnitInterval(thresholds?.werMax) && isUnitInterval(thresholds?.coverageMin) &&
    isFiniteNonNegative(thresholds?.onsetMaeMaxSeconds) && isFiniteNonNegative(thresholds?.onsetP95MaxSeconds) &&
    isFiniteNonNegative(thresholds?.offsetMaeMaxSeconds) && isFiniteNonNegative(thresholds?.offsetP95MaxSeconds) &&
    observed!.wer <= thresholds!.werMax && observed!.coverage >= thresholds!.coverageMin &&
    observed!.onsetMaeSeconds <= thresholds!.onsetMaeMaxSeconds && observed!.onsetP95Seconds <= thresholds!.onsetP95MaxSeconds &&
    observed!.offsetMaeSeconds <= thresholds!.offsetMaeMaxSeconds && observed!.offsetP95Seconds <= thresholds!.offsetP95MaxSeconds;
};

const validCapacity = (value: unknown): value is TrailerCaptionCapacityEvidence => {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<TrailerCaptionCapacityEvidence>;
  return item.provider === TRAILER_CAPTION_PROVIDER && item.contractVersion === TRAILER_CAPTION_CONTRACT_VERSION &&
    typeof item.modelId === "string" && Boolean(item.modelId.trim()) &&
    typeof item.runtimeImageDigest === "string" && imageDigestPattern.test(item.runtimeImageDigest) &&
    Number.isFinite(Date.parse(item.measuredAt ?? "")) && isFinitePositive(item.maxPeakMemoryBytes) &&
    isFinitePositive(item.maxDurationSeconds) && isFinitePositive(item.maxInputBytes) &&
    Number.isSafeInteger(item.maxConcurrentJobs) && Number(item.maxConcurrentJobs) > 0 && item.approved === true;
};

/** Invalid, missing, or legacy (WhisperX-bound) artifacts always fail closed. */
export const parseTrailerCaptionEvidence = (value: unknown): TrailerCaptionEvidenceBundle | null => {
  if (!value || typeof value !== "object") return null;
  const bundle = value as Partial<TrailerCaptionEvidenceBundle>;
  if (bundle.schemaVersion !== 1 || !validCalibration(bundle.calibration) || !validCapacity(bundle.capacity)) return null;
  if (bundle.calibration.modelId !== bundle.capacity.modelId) return null;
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

export const evaluateGroqTrailerCaptionQuality = (input: {
  transcript: string;
  cues: ReadonlyArray<TrailerTimedWord>;
  durationSeconds: number;
  sourceBytes: number;
  provider: string | null;
  modelId: string | null;
  contractVersion: string | null;
  runtimeImageDigest: string;
  calibration: TrailerCaptionCalibration | null;
  capacity: TrailerCaptionCapacityEvidence | null;
}): TrailerCaptionQualityMetrics => {
  const expected = tokens(input.transcript);
  const actual = input.cues.flatMap((cue) => tokens(cue.text));
  const coverage = expected.length ? Math.min(1, actual.length / expected.length) : 0;
  const wer = wordErrorRate(expected, actual);
  const cuePositiveDuration = input.cues.every((cue) => Number.isFinite(cue.startSeconds) && Number.isFinite(cue.endSeconds) && cue.endSeconds > cue.startSeconds);
  const cueMonotonic = input.cues.every((cue, index) => index === 0 || cue.startSeconds >= input.cues[index - 1].startSeconds);
  const cueNonOverlapping = input.cues.every((cue, index) => index === 0 || cue.startSeconds >= input.cues[index - 1].endSeconds);
  const cueWithinDuration = Number.isFinite(input.durationSeconds) && input.durationSeconds > 0 && input.cues.every((cue) => cue.startSeconds >= 0 && cue.endSeconds <= input.durationSeconds);
  const calibration = input.calibration;
  const capacity = input.capacity;
  let reason = "calibration_unavailable";
  let eligible = false;
  if (!calibration || !validCalibration(calibration) || !capacity || !validCapacity(capacity)) {
    reason = "calibration_unavailable";
  } else if (
    input.provider !== TRAILER_CAPTION_PROVIDER || input.modelId !== calibration.modelId ||
    input.contractVersion !== TRAILER_CAPTION_CONTRACT_VERSION || calibration.contractVersion !== input.contractVersion
  ) {
    reason = "transcription_provenance_mismatch";
  } else if (
    capacity.modelId !== calibration.modelId || capacity.runtimeImageDigest !== input.runtimeImageDigest ||
    input.durationSeconds > capacity.maxDurationSeconds || input.sourceBytes > capacity.maxInputBytes
  ) {
    reason = "capacity_unavailable";
  } else if (!expected.length || !actual.length || !input.cues.length) {
    reason = "cue_coverage_insufficient";
  } else if (!cuePositiveDuration || !cueMonotonic || !cueNonOverlapping || !cueWithinDuration) {
    reason = "invalid_cue_timing";
  } else if (coverage < calibration.thresholds.coverageMin || wer > calibration.thresholds.werMax) {
    reason = "quality_below_calibration";
  } else {
    eligible = true;
    reason = "eligible";
  }
  return {
    metricVersion: TRAILER_CAPTION_METRIC_VERSION,
    transcriptTokenCount: expected.length,
    cueTokenCount: actual.length,
    coverage,
    wordErrorRate: wer,
    cueMonotonic,
    cueNonOverlapping,
    cueWithinDuration,
    cuePositiveDuration,
    eligible,
    reason,
  };
};
