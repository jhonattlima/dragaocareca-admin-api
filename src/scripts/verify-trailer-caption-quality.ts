import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  evaluateGroqTrailerCaptionQuality,
  computeTrailerCaptionReviewSetSha256,
  loadTrailerCaptionEvidence,
  parseTrailerCaptionEvidence,
  TRAILER_CAPTION_CONTRACT_VERSION,
  TRAILER_CAPTION_REVIEW_VERSION,
  type TrailerCaptionEvidenceBundle,
  type TrailerCaptionReviewEvidence,
} from "../services/trailer-caption-calibration.service";
import { buildTrailerAssCaptions, TRAILER_RENDER_VISUAL_PROFILE } from "../services/trailer-render-profile.service";

const imageDigest = `sha256:${"c".repeat(64)}`;
const reviewWithoutHash = {
  reviewVersion: TRAILER_CAPTION_REVIEW_VERSION,
  provider: "groq" as const,
  modelId: "whisper-large-v3-turbo",
  contractVersion: TRAILER_CAPTION_CONTRACT_VERSION,
  reviewSetId: "synthetic-test-only",
  sampleCount: 3,
  samples: [
    { sampleId: "short", sourceAudioSha256: "1".repeat(64), outputVideoSha256: "4".repeat(64), durationSeconds: 14.56, approved: true as const },
    { sampleId: "medium", sourceAudioSha256: "2".repeat(64), outputVideoSha256: "5".repeat(64), durationSeconds: 45, approved: true as const },
    { sampleId: "long", sourceAudioSha256: "3".repeat(64), outputVideoSha256: "6".repeat(64), durationSeconds: 84.924082, approved: true as const },
  ],
  scope: "visual_and_synchronization" as const,
  reviewer: "synthetic-test-only",
  reviewedAt: "2026-01-01T00:00:00.000Z",
  approved: true as const,
};
const review = { ...reviewWithoutHash, reviewSetSha256: computeTrailerCaptionReviewSetSha256(reviewWithoutHash) };
const bundle: TrailerCaptionEvidenceBundle = {
  schemaVersion: 2,
  review,
  capacity: {
    provider: "groq",
    modelId: "whisper-large-v3-turbo",
    contractVersion: TRAILER_CAPTION_CONTRACT_VERSION,
    runtimeImageDigest: imageDigest,
    measuredAt: "2026-01-01T00:00:00.000Z",
    maxPeakMemoryBytes: 405_782_528,
    memoryLimitBytes: 805_306_368,
    swapPeakBytes: 0,
    oomEvents: 0,
    maxDurationSeconds: 84.924082,
    maxConcurrentJobs: 1,
    outputValidated: true,
    approved: true,
  },
};

const run = async (): Promise<void> => {
  if (!process.argv.includes("--fixtures-only")) throw new Error("Caption quality verification requires --fixtures-only");
  if (process.env.NODE_ENV !== "development") throw new Error("Caption quality verification is development-only");
  assert.equal(parseTrailerCaptionEvidence(bundle), bundle);
  const ownerReview = JSON.parse(await fs.readFile(path.resolve(process.cwd(), "docs/trailer-caption-review-feat-27.json"), "utf8")) as TrailerCaptionReviewEvidence;
  const evidenceWithOwnerReview = parseTrailerCaptionEvidence({ ...bundle, review: ownerReview });
  assert.equal(evidenceWithOwnerReview?.review.reviewSetSha256, ownerReview.reviewSetSha256,
    "the recorded owner-approved review set must satisfy the runtime evidence contract");
  assert.equal(parseTrailerCaptionEvidence({ ...bundle, schemaVersion: 1 }), null, "legacy quantitative bundles fail closed");
  assert.equal(parseTrailerCaptionEvidence({ ...bundle, review: { ...bundle.review, provider: "whisperx" } }), null);
  assert.equal(parseTrailerCaptionEvidence({ ...bundle, capacity: { ...bundle.capacity, modelId: "another-model" } }), null);
  assert.equal(parseTrailerCaptionEvidence({ ...bundle, capacity: { ...bundle.capacity, runtimeImageDigest: "latest" } }), null);
  assert.equal(parseTrailerCaptionEvidence({ ...bundle, review: { ...bundle.review, samples: bundle.review.samples.slice(1) } }), null, "review-set edits invalidate its hash/count");
  assert.equal(parseTrailerCaptionEvidence({ ...bundle, capacity: { ...bundle.capacity, maxPeakMemoryBytes: bundle.capacity.memoryLimitBytes + 1 } }), null);
  assert.equal(parseTrailerCaptionEvidence({ ...bundle, capacity: { ...bundle.capacity, swapPeakBytes: 1 } }), null,
    "capacity evidence with swap activity is not approved for timed captions");
  assert.equal(parseTrailerCaptionEvidence({ ...bundle, capacity: { ...bundle.capacity, maxConcurrentJobs: 2 } }), null);
  const evidenceDir = await fs.mkdtemp(path.join(os.tmpdir(), "dc-groq-caption-evidence-"));
  try {
    const evidencePath = path.join(evidenceDir, "evidence.json");
    await fs.writeFile(evidencePath, JSON.stringify(bundle), { mode: 0o600 });
    assert.deepEqual(await loadTrailerCaptionEvidence(evidencePath), bundle);
    await fs.chmod(evidencePath, 0o666);
    assert.equal(await loadTrailerCaptionEvidence(evidencePath), null, "group/world-writable calibration artifacts fail closed");
    const symlinkPath = path.join(evidenceDir, "evidence-link.json");
    await fs.symlink(evidencePath, symlinkPath);
    assert.equal(await loadTrailerCaptionEvidence(symlinkPath), null, "symlink calibration artifacts fail closed");
  } finally {
    await fs.rm(evidenceDir, { recursive: true, force: true });
  }

  const base = {
    transcript: "0:00.200 AÇÃO, café!\n0:01.100 episódio 344.",
    cues: [
      { startSeconds: 0.2, endSeconds: 1.1, text: "Ação, café!" },
      { startSeconds: 1.1, endSeconds: 2.0, text: "episódio 344." },
    ],
    durationSeconds: 3,
    sourceBytes: 500_000,
    provider: "groq",
    modelId: "whisper-large-v3-turbo",
    contractVersion: TRAILER_CAPTION_CONTRACT_VERSION,
    runtimeImageDigest: imageDigest,
    review: bundle.review,
    capacity: bundle.capacity,
  };
  const accepted = evaluateGroqTrailerCaptionQuality(base);
  assert.equal(accepted.eligible, true);
  assert.equal(accepted.reason, "eligible_for_preview");
  assert.equal(accepted.transcriptTokenCount, 4);
  assert.equal(accepted.cueTokenCount, 4);

  assert.equal(evaluateGroqTrailerCaptionQuality({ ...base, provider: "gemini" }).reason, "transcription_provenance_mismatch");
  assert.equal(evaluateGroqTrailerCaptionQuality({ ...base, runtimeImageDigest: "" }).reason, "capacity_unavailable");
  assert.equal(evaluateGroqTrailerCaptionQuality({ ...base, durationSeconds: 85 }).reason, "capacity_unavailable");
  assert.equal(evaluateGroqTrailerCaptionQuality({ ...base, transcript: "0:00.200 palavra manualmente corrigida\n0:01.100 texto ajustado", cues: base.cues }).reason, "eligible_for_preview", "operator word corrections are reviewed in the staged preview, not rejected by invented WER thresholds");
  assert.equal(evaluateGroqTrailerCaptionQuality({ ...base, cues: [{ ...base.cues[0], endSeconds: 0.1 }, base.cues[1]] }).reason, "invalid_cue_timing");
  assert.equal(evaluateGroqTrailerCaptionQuality({ ...base, review: null }).reason, "calibration_unavailable");

  const ass = buildTrailerAssCaptions([{ words: [{ startSeconds: 0, endSeconds: 0.5, text: "{\\an8}mal\nicious" }] }]);
  assert.equal(ass.includes("{\\an8}mal"), false, "untrusted transcript markup is neutralized before ASS interpolation");
  assert.equal(ass.includes("mal\nicious"), false, "control/newline characters cannot inject ASS events");
  const phraseEvents = buildTrailerAssCaptions([{ words: [
    { startSeconds: 0.125, endSeconds: 1.75, text: "Uma frase longa que deve permanecer em seu próprio evento e respeitar o espaço reservado." },
    { startSeconds: 1.75, endSeconds: 3, text: "A segunda frase só aparece no tempo que pertence a ela." },
  ] }]).split(/\r?\n/u).filter((line) => line.startsWith("Dialogue:"));
  assert.ok(phraseEvents.length > 2, "long Groq phrases split into fixed-size cards");
  assert.match(phraseEvents[0], /Dialogue: 0,0:00:00\.13,/u);
  const secondPhraseStart = phraseEvents.find((line) => line.includes("A segunda"));
  assert.ok(secondPhraseStart);
  assert.match(secondPhraseStart, /Dialogue: 0,0:00:01\.75,/u);
  assert.ok(phraseEvents.every((line) => (line.match(/\\N/gu) ?? []).length <= 1), "each card stays within the reserved two-line caption area");
  assert.ok(phraseEvents.every((line) => line.includes("{\\an5\\pos(640,1143)}")), "all cards share one fixed center point");
  assert.equal(TRAILER_RENDER_VISUAL_PROFILE.width, 1280);
  assert.equal(TRAILER_RENDER_VISUAL_PROFILE.height, 1280);
  assert.equal(TRAILER_RENDER_VISUAL_PROFILE.captions.fontName, "Montserrat");
  assert.equal(TRAILER_RENDER_VISUAL_PROFILE.captions.fontSize, 75);
  assert.equal(TRAILER_RENDER_VISUAL_PROFILE.waveform.gradientStart, "#00ffff");
  assert.equal(TRAILER_RENDER_VISUAL_PROFILE.waveform.gradientEnd, "#ff00ff");
  console.log("Groq trailer caption quality and fail-closed calibration checks passed.");
};

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
