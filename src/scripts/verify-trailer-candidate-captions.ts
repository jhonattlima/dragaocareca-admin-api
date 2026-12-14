import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import type { TrailerCaptionAlignmentResult } from "../services/trailer-caption-calibration.service";
import {
  TRAILER_CAPTION_CONTRACT_VERSION,
  TRAILER_CAPTION_METRIC_VERSION,
  type TrailerCaptionEvidenceBundle,
} from "../services/trailer-caption-calibration.service";
const GROQ_TRAILER_TRANSCRIPT_CONTRACT = "groq-verbose-json-word-timestamps/trailer-ms-v2";

const hash = (value: Buffer | string): string => createHash("sha256").update(value).digest("hex");

const run = async (): Promise<void> => {
  if (!process.argv.includes("--fake-only")) throw new Error("Caption candidate verification requires --fake-only");
  if (process.env.NODE_ENV !== "development") throw new Error("Caption candidate verification is development-only");
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "dc-trailer-captions-"));
  const mediaRoot = path.join(root, "media");
  const dbPath = path.join(root, "captions.sqlite");
  try {
    Object.assign(process.env, {
      SQLITE_PATH: dbPath,
      SQLITE_RESET: "true",
      MEDIA_STORAGE_ROOT: mediaRoot,
      MEDIA_EPISODES_DIR: path.join(mediaRoot, "episodes"),
      MEDIA_EPISODES_STAGING_DIR: path.join(mediaRoot, "staging"),
      MEDIA_BACKUP_ROOT: path.join(mediaRoot, "backups"),
      MEDIA_BACKUP_EPISODES_DIR: path.join(mediaRoot, "backups", "episodes"),
      TRAILER_CANDIDATES_ROOT: path.join(root, "private", "candidates"),
      TRAILER_CANDIDATE_RENDER_ENABLED: "true",
      TRAILER_CAPTION_UNSAFE_TEST_MODE: "false",
      TRAILER_CAPTION_RUNTIME_IMAGE_DIGEST: `sha256:${"c".repeat(64)}`,
      DISABLE_BACKGROUND_WORKERS: "true",
    });
    const legacyDbPath = path.join(root, "legacy-candidates.sqlite");
    const legacyDb = new DatabaseSync(legacyDbPath);
    legacyDb.exec(`CREATE TABLE trailer_candidate_versions (
      candidate_id TEXT PRIMARY KEY,
      trailer_transcript_sha256 TEXT,
      audio_sha256 TEXT NOT NULL,
      profile_revision INTEGER NOT NULL
    );
    INSERT INTO trailer_candidate_versions (candidate_id, trailer_transcript_sha256, audio_sha256, profile_revision)
    VALUES ('legacy-candidate', NULL, '${"a".repeat(64)}', 1);`);
    const sqliteModule = await import("../database/sqlite.js") as unknown as {
      ensureTrailerCandidateCaptionColumns: (database: DatabaseSync) => void;
      ensureTrailerCandidateTranscriptColumns: (database: DatabaseSync) => void;
    };
    sqliteModule.ensureTrailerCandidateTranscriptColumns(legacyDb);
    sqliteModule.ensureTrailerCandidateCaptionColumns(legacyDb);
    const legacyColumns = new Set((legacyDb.prepare("PRAGMA table_info(trailer_candidate_versions)").all() as Array<{ name: string }>).map((column) => column.name));
    for (const column of ["trailer_transcription_provider", "trailer_transcription_model_id", "trailer_transcription_contract_version", "caption_mode", "caption_status", "caption_reason_code", "caption_audio_sha256", "caption_transcript_sha256", "caption_aligner_version", "caption_model_id", "caption_model_revision", "caption_model_sha256", "caption_profile_revision", "caption_output_sha256"]) {
      assert.equal(legacyColumns.has(column), true, `legacy migration adds ${column}`);
    }
    const migratedLegacy = legacyDb.prepare("SELECT * FROM trailer_candidate_versions WHERE candidate_id = 'legacy-candidate'").get() as Record<string, unknown>;
    assert.equal(migratedLegacy.caption_mode, "automatic");
    assert.equal(migratedLegacy.caption_status, "waveform_only");
    assert.equal(migratedLegacy.caption_reason_code, "quality_calibration_unavailable");
    legacyDb.close();
    // Creating the empty DB first prevents connectDb's legacy-database migration fallback.
    await fs.promises.writeFile(dbPath, Buffer.alloc(0), { flag: "wx", mode: 0o600 });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => { throw new Error("Outbound network is forbidden in fake-only verification"); }) as typeof fetch;
    try {
      const [{ connectDb }, { episodeRepository }, { episodeSchema }, mediaLayout, candidateService, candidates, worker] = await Promise.all([
        import("../database/connect.js"),
        import("../database/repositories/episode.repository.js"),
        import("../schemas/episode.js"),
        import("../services/episode-media-layout.service.js"),
        import("../services/trailer-candidate.service.js"),
        import("../database/repositories/trailer-candidate.repository.js"),
        import("../workers/trailer-candidate.worker.js"),
      ]);
      await connectDb();
      const createFixture = async (episodeId: number, text: string, captionMode: "automatic" | "disabled" = "automatic") => {
        episodeRepository.create(episodeSchema.parse({
          episodeId, title: `Caption offline fixture ${episodeId}`, summary: "Synthetic fake-only verification",
          pubDate: new Date("2026-01-01T00:00:00.000Z"), explicit: "no", authors: [], guests: [], tags: [], citations: [],
          musicCredits: [JSON.stringify({ name: "Synthetic Fixture", links: [{ url: "https://example.invalid/fixture" }] })],
          coverCredits: [], launchNotificationState: "idle",
        }));
        const coverPath = mediaLayout.getEpisodeMediaStagingPath(episodeId, "cover");
        const audioPath = mediaLayout.getEpisodeMediaStagingPath(episodeId, "trailer");
        await fs.promises.mkdir(path.dirname(coverPath), { recursive: true });
        await fs.promises.writeFile(coverPath, `synthetic-cover-${episodeId}`);
        await fs.promises.writeFile(audioPath, `synthetic-audio-${episodeId}`);
        const fingerprint = await candidateService.getCurrentTrailerCandidateSourceFingerprint(episodeId);
        const created = await candidateService.createTrailerCandidateWithTranscript(episodeId, "fake@example.invalid", fingerprint!, text, captionMode);
        candidates.trailerCandidateRepository.updateTrailerTranscript(created.candidateId, {
          status: "done", provider: "groq", modelId: "whisper-large-v3-turbo",
          contractVersion: GROQ_TRAILER_TRANSCRIPT_CONTRACT,
        });
        const candidate = candidates.trailerCandidateRepository.findById(created.candidateId)!;
        const snapshot = await candidateService.trailerCandidateStoragePath(candidate.snapshotRelativePath);
        await fs.promises.writeFile(path.join(snapshot, "groq-word-timings.json"), JSON.stringify({
          audioSha256: candidate.audioSha256,
          segments: [
            { startSeconds: 0.2, endSeconds: 1.1, text: "Olá", wordTimings: [{ startSeconds: 0.2, endSeconds: 0.55, text: "Olá" }] },
            { startSeconds: 1.1, endSeconds: 3, text: "mundo", wordTimings: [{ startSeconds: 1.1, endSeconds: 1.55, text: "mundo" }] },
          ],
        }));
        return candidate;
      };
      const evidence: TrailerCaptionEvidenceBundle = {
        schemaVersion: 1,
        calibration: {
          schemaVersion: 1, metricVersion: TRAILER_CAPTION_METRIC_VERSION,
          calibrationId: "synthetic-test-only", provider: "groq", modelId: "whisper-large-v3-turbo",
          contractVersion: TRAILER_CAPTION_CONTRACT_VERSION,
          referenceSetId: "synthetic-test-only", referenceSetSha256: "a".repeat(64), sampleCount: 1,
          humanReviewed: true, reviewer: "synthetic-fixture-only", reviewedAt: "2026-01-01T00:00:00Z",
          observed: { wer: 0, coverage: 1, onsetMaeSeconds: 0, onsetP95Seconds: 0, offsetMaeSeconds: 0, offsetP95Seconds: 0 },
          thresholds: { werMax: 0, coverageMin: 1, onsetMaeMaxSeconds: 0.01, onsetP95MaxSeconds: 0.01,
            offsetMaeMaxSeconds: 0.01, offsetP95MaxSeconds: 0.01 }, approved: true,
        },
        capacity: {
          provider: "groq", modelId: "whisper-large-v3-turbo", contractVersion: TRAILER_CAPTION_CONTRACT_VERSION,
          runtimeImageDigest: `sha256:${"c".repeat(64)}`, measuredAt: "2026-01-01T00:00:00Z",
          maxPeakMemoryBytes: 1, maxDurationSeconds: 30, maxInputBytes: 1_000_000, maxConcurrentJobs: 1, approved: true,
        },
      };
      const transcript = "0:00.200 Olá\n0:01.100 mundo";
      const referenceWords = [
        { startSeconds: 0.2, endSeconds: 1, text: "Olá" },
        { startSeconds: 1.1, endSeconds: 1.8, text: "mundo" },
      ];
      const alignmentFor = async (candidate: typeof first, words: typeof referenceWords = referenceWords): Promise<TrailerCaptionAlignmentResult> => {
        const candidateAudioPath = await candidateService.trailerCandidateStoragePath(path.join(candidate.snapshotRelativePath, "trailer.mp3"));
        const candidateTranscriptPath = await candidateService.trailerCandidateExistingFilePath(candidate.trailerTranscriptRelativePath!);
        return {
          status: "aligned", reason: "aligned", audioSha256: hash(await fs.promises.readFile(candidateAudioPath)),
          transcriptSha256: hash(await fs.promises.readFile(candidateTranscriptPath)), provider: "groq",
          modelId: "whisper-large-v3-turbo", contractVersion: GROQ_TRAILER_TRANSCRIPT_CONTRACT, profileId: candidate.profileId,
          profileRevision: candidate.profileRevision, words,
        };
      };
      const first = await createFixture(992051, transcript);
      const firstTranscriptPath = await candidateService.trailerCandidateExistingFilePath(first.trailerTranscriptRelativePath!);
      assert.equal(
        (await fs.promises.stat(firstTranscriptPath)).mode & 0o777,
        candidateService.TRAILER_CANDIDATE_SHARED_FILE_MODE,
        "private candidate transcripts must remain group-readable by the isolated caption worker",
      );
      const audioPath = await candidateService.trailerCandidateStoragePath(path.join(first.snapshotRelativePath, "trailer.mp3"));
      const firstAudioHash = hash(await fs.promises.readFile(audioPath));
      const transcriptHash = hash(await fs.promises.readFile(firstTranscriptPath));
      let renderedCaption = false;
      let captionRenderCalls = 0;
      const fakeRunner = async (command: string, args: string[]) => {
        const target = args[args.length - 1];
        if (command === "ffprobe") {
          const source = target === audioPath;
          return { stdout: JSON.stringify(source
            ? { streams: [{ codec_type: "audio", duration: "3" }] }
            : { format: { duration: "3" }, streams: [
              { codec_type: "video", codec_name: "h264", profile: "Main", width: 1280, height: 1280, pix_fmt: "yuv420p", sample_aspect_ratio: "1:1", duration: "3" },
              { codec_type: "audio", codec_name: "aac", duration: "3" },
            ] }), stderr: "" };
        }
        if (command === "ffmpeg" && args.includes("null")) return { stdout: "", stderr: "" };
        const caption = args.some((arg) => arg.includes("subtitles="));
        if (caption) { renderedCaption = true; captionRenderCalls += 1; }
        await fs.promises.mkdir(path.dirname(target), { recursive: true });
        await fs.promises.writeFile(target, caption ? "FAKE-CAPTIONED-MP4" : "FAKE-WAVEFORM-MP4");
        return { stdout: "", stderr: "" };
      };
      const alignCaptions = async (_input: { candidate: typeof first; audioPath: string }): Promise<TrailerCaptionAlignmentResult> => ({
        status: "aligned", reason: "aligned", audioSha256: firstAudioHash, transcriptSha256: transcriptHash,
        provider: "groq", modelId: "whisper-large-v3-turbo", contractVersion: GROQ_TRAILER_TRANSCRIPT_CONTRACT,
        profileId: first.profileId, profileRevision: first.profileRevision,
        words: referenceWords,
      });
      await worker.processTrailerCandidate(first, {
        availableBytes: async () => 2 ** 40,
        processRunner: fakeRunner,
        alignCaptions,
        captionEvidence: evidence,
      });
      const ready = candidates.trailerCandidateRepository.findById(first.candidateId)!;
      assert.equal(ready.status, "ready");
      assert.equal((ready as unknown as Record<string, unknown>).captionStatus, "included");
      assert.equal((ready as unknown as Record<string, unknown>).captionAudioSha256, firstAudioHash);
      assert.equal((ready as unknown as Record<string, unknown>).captionTranscriptSha256, transcriptHash);
      assert.equal(ready.captionModelId, "whisper-large-v3-turbo");
      assert.equal((ready as unknown as Record<string, unknown>).captionProfileRevision, first.profileRevision);
      assert.equal(typeof (ready as unknown as Record<string, unknown>).captionOutputSha256, "string");
      const readyPath = await candidateService.trailerCandidateExistingFilePath(ready.outputRelativePath!);
      assert.equal(await fs.promises.readFile(readyPath, "utf8"), "FAKE-CAPTIONED-MP4");
      assert.equal(renderedCaption, true, "eligible exact-text cues produce a separate captioned output before ready promotion");

      const editedCandidateResult = await candidateService.createTrailerCandidateWithTranscript(
        first.episodeId,
        "fake@example.invalid",
        first.sourceFingerprint,
        "0:00.250 Olá corrigido\n0:01.200 mundo",
      );
      const editedCandidate = candidates.trailerCandidateRepository.findById(editedCandidateResult.candidateId)!;
      assert.equal(editedCandidate.trailerTranscriptionProvider, "groq", "manual text edits inherit trusted source provenance from the current Groq transcript");
      assert.equal(editedCandidate.trailerTranscriptionModelId, "whisper-large-v3-turbo");
      assert.equal(editedCandidate.trailerTranscriptionContractVersion, GROQ_TRAILER_TRANSCRIPT_CONTRACT);
      const copiedTimingPath = await candidateService.trailerCandidateStoragePath(path.join(editedCandidate.snapshotRelativePath, "groq-word-timings.json"));
      assert.equal(JSON.parse(await fs.promises.readFile(copiedTimingPath, "utf8")).audioSha256, editedCandidate.audioSha256,
        "word-level timings are carried into transcript-edit regeneration candidates");

      const second = await createFixture(992052, transcript);
      const secondTranscriptPath = await candidateService.trailerCandidateExistingFilePath(second.trailerTranscriptRelativePath!);
      const secondAudioPath = await candidateService.trailerCandidateStoragePath(path.join(second.snapshotRelativePath, "trailer.mp3"));
      await worker.processTrailerCandidate(second, {
        availableBytes: async () => 2 ** 40,
        processRunner: fakeRunner,
        captionEvidence: evidence,
        alignCaptions: async () => ({
          status: "aligned", reason: "aligned", audioSha256: hash(await fs.promises.readFile(secondAudioPath)),
          transcriptSha256: hash(await fs.promises.readFile(secondTranscriptPath)).replace(/^./u, "0"),
          provider: "groq", modelId: "whisper-large-v3-turbo", contractVersion: GROQ_TRAILER_TRANSCRIPT_CONTRACT,
          profileId: second.profileId, profileRevision: second.profileRevision,
          words: referenceWords,
        }),
      });
      const staleReady = candidates.trailerCandidateRepository.findById(second.candidateId)!;
      const stalePath = await candidateService.trailerCandidateExistingFilePath(staleReady.outputRelativePath!);
      assert.equal(staleReady.status, "ready", "transcript hash mismatch must not fail candidate generation");
      assert.equal(await fs.promises.readFile(stalePath, "utf8"), "FAKE-WAVEFORM-MP4", "stale cue evidence falls back to the already validated waveform");

      // Source changes invalidate the old ready candidate without deleting its
      // snapshot or output. Both media inputs participate in the fingerprint.
      await fs.promises.writeFile(mediaLayout.getEpisodeMediaStagingPath(992052, "trailer"), "changed-audio");
      let changedReview = await candidateService.getTrailerCandidateReviewStatus(992052, second.candidateId);
      assert.equal(changedReview?.isCurrent, false, "changed trailer audio makes the previous candidate stale");
      await fs.promises.writeFile(mediaLayout.getEpisodeMediaStagingPath(992052, "cover"), "changed-cover");
      changedReview = await candidateService.getTrailerCandidateReviewStatus(992052, second.candidateId);
      assert.equal(changedReview?.isCurrent, false, "changed cover keeps the previous candidate stale");
      assert.equal(await fs.promises.readFile(stalePath, "utf8"), "FAKE-WAVEFORM-MP4", "stale source changes preserve the ready output");

      const noCalibration = await createFixture(992053, transcript);
      const noCalibrationAudio = await candidateService.trailerCandidateStoragePath(path.join(noCalibration.snapshotRelativePath, "trailer.mp3"));
      const noCalibrationTranscript = await candidateService.trailerCandidateExistingFilePath(noCalibration.trailerTranscriptRelativePath!);
      const noCalibrationRunner = async (command: string, args: string[]) => {
        if (command === "ffmpeg" && args.some((arg) => arg.includes("subtitles="))) throw new Error("synthetic caption filter failure");
        return fakeRunner(command, args);
      };
      await worker.processTrailerCandidate(noCalibration, {
        availableBytes: async () => 2 ** 40,
        processRunner: noCalibrationRunner,
        captionEvidence: null,
        alignCaptions: async () => ({
          status: "aligned", reason: "aligned", audioSha256: hash(await fs.promises.readFile(noCalibrationAudio)),
          transcriptSha256: hash(await fs.promises.readFile(noCalibrationTranscript)), provider: "groq",
          modelId: "whisper-large-v3-turbo", contractVersion: GROQ_TRAILER_TRANSCRIPT_CONTRACT, profileId: noCalibration.profileId,
          profileRevision: noCalibration.profileRevision, words: referenceWords,
        }),
      });
      const fallbackReady = candidates.trailerCandidateRepository.findById(noCalibration.candidateId)!;
      const fallbackPath = await candidateService.trailerCandidateExistingFilePath(fallbackReady.outputRelativePath!);
      assert.equal(fallbackReady.status, "ready", "missing quality calibration and caption failure do not block the waveform candidate");
      assert.equal((fallbackReady as unknown as Record<string, unknown>).captionStatus, "waveform_only");
      assert.equal((fallbackReady as unknown as Record<string, unknown>).captionReasonCode, "quality_calibration_unavailable");
      assert.equal(await fs.promises.readFile(fallbackPath, "utf8"), "FAKE-WAVEFORM-MP4");

      const disabled = await createFixture(992055, transcript, "disabled");
      await worker.processTrailerCandidate(disabled, {
        availableBytes: async () => 2 ** 40,
        processRunner: fakeRunner,
        alignCaptions,
        captionEvidence: evidence,
      });
      const disabledReady = candidates.trailerCandidateRepository.findById(disabled.candidateId)!;
      assert.equal(disabledReady.status, "ready");
      assert.equal(disabledReady.captionMode, "disabled");
      assert.equal(disabledReady.captionStatus, "waveform_only");
      assert.equal(disabledReady.captionReasonCode, "captions_disabled");
      assert.equal(captionRenderCalls, 1, "explicit opt-out skips caption rendering even when test-only gates pass");

      const noCapacity = await createFixture(992056, transcript);
      await worker.processTrailerCandidate(noCapacity, {
        availableBytes: async () => 2 ** 40,
        processRunner: fakeRunner,
        captionEvidence: { ...evidence, capacity: { ...evidence.capacity, maxDurationSeconds: 1 } },
        alignCaptions: async () => alignmentFor(noCapacity),
      });
      const noCapacityReady = candidates.trailerCandidateRepository.findById(noCapacity.candidateId)!;
      assert.equal(noCapacityReady.status, "ready");
      assert.equal(noCapacityReady.captionStatus, "waveform_only");
      assert.equal(noCapacityReady.captionReasonCode, "capacity_unavailable");

      const timingRecovery = await createFixture(992060, transcript);
      const timingRecoveryDirectory = await candidateService.trailerCandidateStoragePath(timingRecovery.snapshotRelativePath);
      await fs.promises.unlink(path.join(timingRecoveryDirectory, "groq-word-timings.json"));
      await worker.processTrailerCandidate(timingRecovery, {
        availableBytes: async () => 2 ** 40,
        processRunner: fakeRunner,
        captionEvidence: evidence,
        transcribe: async () => ({
          text: transcript, provider: "groq", modelId: "whisper-large-v3-turbo", contractVersion: GROQ_TRAILER_TRANSCRIPT_CONTRACT,
          segments: [
            { startSeconds: 0.2, endSeconds: 1.1, text: "Olá", wordTimings: [{ startSeconds: 0.2, endSeconds: 0.55, text: "Olá" }] },
            { startSeconds: 1.1, endSeconds: 3, text: "mundo", wordTimings: [{ startSeconds: 1.1, endSeconds: 1.55, text: "mundo" }] },
          ],
        }),
      });
      const recoveredTimingFile = JSON.parse(await fs.promises.readFile(path.join(timingRecoveryDirectory, "groq-word-timings.json"), "utf8")) as { segments?: unknown[] };
      assert.equal(recoveredTimingFile.segments?.length, 2, "legacy ready transcripts acquire and retain precise word timings on regeneration");

      const poorTiming = await createFixture(992057, transcript);
      const invalidWords = [
        { startSeconds: -0.2, endSeconds: 1, text: "Olá" },
        { startSeconds: 1.1, endSeconds: 1.8, text: "mundo" },
      ];
      await worker.processTrailerCandidate(poorTiming, {
        availableBytes: async () => 2 ** 40,
        processRunner: fakeRunner,
        alignCaptions: async () => alignmentFor(poorTiming, invalidWords),
        captionEvidence: evidence,
      });
      const poorTimingReady = candidates.trailerCandidateRepository.findById(poorTiming.candidateId)!;
      assert.equal(poorTimingReady.status, "ready");
      assert.equal(poorTimingReady.captionReasonCode, "alignment_timing_invalid");

      const missingModel = await createFixture(992058, transcript);
      await worker.processTrailerCandidate(missingModel, {
        availableBytes: async () => 2 ** 40,
        processRunner: fakeRunner,
        alignCaptions: async () => ({ status: "unavailable", reason: "alignment_failed" }),
        captionEvidence: evidence,
      });
      const missingModelReady = candidates.trailerCandidateRepository.findById(missingModel.candidateId)!;
      assert.equal(missingModelReady.status, "ready");
      assert.equal(missingModelReady.captionStatus, "waveform_only");
      assert.equal(missingModelReady.captionReasonCode, "alignment_failed");

      const renderFailure = await createFixture(992059, transcript);
      let captionRenderFailed = false;
      const failingCaptionRunner = async (command: string, args: string[]) => {
        if (command === "ffmpeg" && args.some((arg) => arg.includes("subtitles="))) {
          captionRenderFailed = true;
          throw new Error("synthetic ASS/FFmpeg failure");
        }
        return fakeRunner(command, args);
      };
      await worker.processTrailerCandidate(renderFailure, {
        availableBytes: async () => 2 ** 40,
        processRunner: failingCaptionRunner,
        alignCaptions: async () => alignmentFor(renderFailure),
        captionEvidence: evidence,
      });
      const renderFailureReady = candidates.trailerCandidateRepository.findById(renderFailure.candidateId)!;
      const renderFailurePath = await candidateService.trailerCandidateExistingFilePath(renderFailureReady.outputRelativePath!);
      assert.equal(captionRenderFailed, true, "eligible caption candidate exercises the synthetic FFmpeg failure");
      assert.equal(renderFailureReady.status, "ready");
      assert.equal(renderFailureReady.captionStatus, "waveform_only");
      assert.equal(renderFailureReady.captionReasonCode, "caption_render_failed");
      assert.equal(await fs.promises.readFile(renderFailurePath, "utf8"), "FAKE-WAVEFORM-MP4");

      const stale = await createFixture(992054, transcript);
      const staleClaim = candidates.trailerCandidateRepository.claim(stale.candidateId, `${stale.candidateId}-attempt`)!;
      const editedFingerprint = await candidateService.getCurrentTrailerCandidateSourceFingerprint(stale.episodeId);
      const edited = await candidateService.createTrailerCandidateWithTranscript(stale.episodeId, "fake@example.invalid", editedFingerprint!, "Olá, mundo editado.");
      const staleRevisionUpdate = candidates.trailerCandidateRepository.updateCaptionState(staleClaim.candidateId, {
        sourceFingerprint: staleClaim.sourceFingerprint,
        audioSha256: staleClaim.audioSha256,
        transcriptSha256: staleClaim.trailerTranscriptSha256,
      }, {
        status: "included", reasonCode: null, audioSha256: staleClaim.audioSha256,
        transcriptSha256: staleClaim.trailerTranscriptSha256, outputSha256: "d".repeat(64),
      });
      assert.equal(staleRevisionUpdate, false, "a late aligner result cannot mutate a superseded transcript revision");
      assert.equal(candidates.trailerCandidateRepository.findById(stale.candidateId)?.captionStatus, "waveform_only");
      const staleReview = await candidateService.getTrailerCandidateReviewStatus(stale.episodeId, stale.candidateId);
      assert.equal(staleReview?.isCurrent, false, "superseded transcript revisions are not current review candidates");
      const { decideTrailerCandidate } = await import("../services/trailer-candidate-approval.service.js");
      const staleDecision = await decideTrailerCandidate({
        episodeId: stale.episodeId, candidateId: stale.candidateId, decision: "approve",
        expectedSourceFingerprint: stale.sourceFingerprint, expectedVersion: stale.version, actorEmail: "fake@example.invalid",
      });
      assert.deepEqual(staleDecision, { status: "conflict", code: "stale" });
      assert.equal(candidates.trailerCandidateRepository.findById(edited.candidateId)?.captionStatus, "waveform_only");

      const reopened = new DatabaseSync(dbPath, { readOnly: true });
      const persisted = reopened.prepare("SELECT caption_status, caption_transcript_sha256, caption_output_sha256 FROM trailer_candidate_versions WHERE candidate_id = ?").get(first.candidateId) as Record<string, unknown>;
      assert.equal(persisted.caption_status, "included", "caption state must survive an independent SQLite reopen");
      assert.equal(persisted.caption_transcript_sha256, transcriptHash);
      assert.equal(persisted.caption_output_sha256, ready.outputSha256);
      reopened.close();

      assert.equal(await fs.promises.access(dbPath).then(() => true), true);
      const database = await import("../database/sqlite.js");
      database.getDb().close();
      const restart = spawnSync(process.execPath, ["-e", `
        const { connectDb } = require(${JSON.stringify(path.resolve(process.cwd(), "dist/database/connect.js"))});
        const { trailerCandidateRepository } = require(${JSON.stringify(path.resolve(process.cwd(), "dist/database/repositories/trailer-candidate.repository.js"))});
        connectDb().then(() => {
          const row = trailerCandidateRepository.findById(${JSON.stringify(first.candidateId)});
          process.stdout.write(JSON.stringify({ status: row?.captionStatus, transcriptHash: row?.captionTranscriptSha256, outputHash: row?.captionOutputSha256 }));
        }).catch(() => process.exitCode = 1);
      `], { cwd: process.cwd(), env: { ...process.env, SQLITE_RESET: "false" }, encoding: "utf8" });
      assert.equal(restart.status, 0, `restarted API fixture process must read persisted caption provenance: ${restart.stderr}`);
      const restartPayload = JSON.parse(restart.stdout.slice(restart.stdout.lastIndexOf("{")).trim()) as Record<string, unknown>;
      assert.deepEqual(restartPayload, { status: "included", transcriptHash, outputHash: ready.outputSha256 });
      console.log("PASS: fake-only exact transcript captions, stale-hash fallback, and missing-model behavior");
    } finally {
      globalThis.fetch = originalFetch;
    }
  } finally {
    await fs.promises.rm(root, { recursive: true, force: true });
  }
};

run().catch((error) => { console.error(error instanceof Error ? error.message : "Caption verifier failed"); process.exitCode = 1; });
