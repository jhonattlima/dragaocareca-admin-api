import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  evaluateGroqTrailerCaptionQuality,
  loadTrailerCaptionEvidence,
  parseTrailerCaptionEvidence,
  TRAILER_CAPTION_CONTRACT_VERSION,
  TRAILER_CAPTION_METRIC_VERSION,
  type TrailerCaptionEvidenceBundle,
} from "../services/trailer-caption-calibration.service";
import { buildTrailerAssCaptions, TRAILER_RENDER_VISUAL_PROFILE } from "../services/trailer-render-profile.service";

const imageDigest = `sha256:${"c".repeat(64)}`;
const bundle: TrailerCaptionEvidenceBundle = {
  schemaVersion: 1,
  calibration: {
    schemaVersion: 1,
    metricVersion: TRAILER_CAPTION_METRIC_VERSION,
    calibrationId: "synthetic-test-only",
    provider: "groq",
    modelId: "whisper-large-v3-turbo",
    contractVersion: TRAILER_CAPTION_CONTRACT_VERSION,
    referenceSetId: "synthetic-test-only",
    referenceSetSha256: "a".repeat(64),
    sampleCount: 1,
    humanReviewed: true,
    reviewer: "synthetic-test-only",
    reviewedAt: "2026-01-01T00:00:00.000Z",
    observed: { wer: 0, coverage: 1, onsetMaeSeconds: 0, onsetP95Seconds: 0, offsetMaeSeconds: 0, offsetP95Seconds: 0 },
    thresholds: {
      werMax: 0,
      coverageMin: 1,
      onsetMaeMaxSeconds: 0.1,
      onsetP95MaxSeconds: 0.2,
      offsetMaeMaxSeconds: 0.1,
      offsetP95MaxSeconds: 0.2,
    },
    approved: true,
  },
  capacity: {
    provider: "groq",
    modelId: "whisper-large-v3-turbo",
    contractVersion: TRAILER_CAPTION_CONTRACT_VERSION,
    runtimeImageDigest: imageDigest,
    measuredAt: "2026-01-01T00:00:00.000Z",
    maxPeakMemoryBytes: 512 * 1024 * 1024,
    maxDurationSeconds: 60,
    maxInputBytes: 10_000_000,
    maxConcurrentJobs: 1,
    approved: true,
  },
};

const run = async (): Promise<void> => {
  if (!process.argv.includes("--fixtures-only")) throw new Error("Caption quality verification requires --fixtures-only");
  if (process.env.NODE_ENV !== "development") throw new Error("Caption quality verification is development-only");
  assert.equal(parseTrailerCaptionEvidence(bundle), bundle);
  assert.equal(parseTrailerCaptionEvidence({ ...bundle, schemaVersion: 2 }), null);
  assert.equal(parseTrailerCaptionEvidence({ ...bundle, calibration: { ...bundle.calibration, provider: "whisperx" } }), null);
  assert.equal(parseTrailerCaptionEvidence({ ...bundle, capacity: { ...bundle.capacity, modelId: "another-model" } }), null);
  assert.equal(parseTrailerCaptionEvidence({ ...bundle, capacity: { ...bundle.capacity, runtimeImageDigest: "latest" } }), null);
  assert.equal(parseTrailerCaptionEvidence({ ...bundle, calibration: { ...bundle.calibration, observed: { ...bundle.calibration.observed, wer: 0.5 } } }), null);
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
    calibration: bundle.calibration,
    capacity: bundle.capacity,
  };
  const accepted = evaluateGroqTrailerCaptionQuality(base);
  assert.equal(accepted.eligible, true);
  assert.equal(accepted.reason, "eligible");
  assert.equal(accepted.coverage, 1);
  assert.equal(accepted.wordErrorRate, 0);
  assert.equal(accepted.metricVersion, TRAILER_CAPTION_METRIC_VERSION);

  assert.equal(evaluateGroqTrailerCaptionQuality({ ...base, provider: "gemini" }).reason, "transcription_provenance_mismatch");
  assert.equal(evaluateGroqTrailerCaptionQuality({ ...base, runtimeImageDigest: "" }).reason, "capacity_unavailable");
  assert.equal(evaluateGroqTrailerCaptionQuality({ ...base, durationSeconds: 61 }).reason, "capacity_unavailable");
  assert.equal(evaluateGroqTrailerCaptionQuality({ ...base, transcript: "texto extra texto extra", cues: base.cues }).reason, "quality_below_calibration");
  assert.equal(evaluateGroqTrailerCaptionQuality({ ...base, cues: [{ ...base.cues[0], endSeconds: 0.1 }, base.cues[1]] }).reason, "invalid_cue_timing");
  assert.equal(evaluateGroqTrailerCaptionQuality({ ...base, calibration: null }).reason, "calibration_unavailable");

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
