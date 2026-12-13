# Feat-03 — Groq timed-caption recertification (interim evidence)

**Status: DRAFT — owner review and representative capacity evidence are still required.** This document does not approve the caption feature or production settings.

## Current production state

- The API's timed-caption path uses phrase timestamps from Groq's `verbose_json` transcription result. The active model observed during the VPS run was `whisper-large-v3-turbo`.
- The old calibration code still identifies WhisperX 3.8.6 and the Wav2Vec2 Portuguese model. That evidence does not certify Groq phrase timestamps.
- `TRAILER_CAPTION_UNSAFE_TEST_MODE` remains enabled in production. `TRAILER_CANDIDATE_RETENTION_DAYS` remains unset. Neither setting was changed for this task.
- No production database row, episode media, trailer candidate, approved trailer, or persistent configuration was changed.

## Corrections implemented on the Feat-03 branch

- Keep up to millisecond precision from the Groq segment start through trailer transcript formatting; episode transcripts retain their existing whole-second format and separate checkpoint identity.
- Sort phrase cues deterministically, combine duplicate starts without dropping recognized text, and clamp each cue end to the next cue start.
- Render each Groq phrase as its own timed ASS event. Do not merge adjacent phrases into a shared event or invent word-level timing.
- Wrap and size long phrase text within the reserved caption area, preserve 35 px side margins, and reject phrases that cannot fit the safe area. Existing waveform-only fallback remains available.

The renderer's prior `WrapStyle: 2` disabled automatic word wrapping; event-level zero margins and explicit positioning also bypassed the configured padding. The current implementation does explicit bounded line layout. See the [libass ASS format guide](https://github.com/libass/libass/wiki/ASS-File-Format-Guide) for the wrapping and event-margin rules.

## VPS sample observations

These are operational observations, not a human-reviewed reference set:

| Input | Groq output | Normalization | Notes |
|---|---:|---:|---|
| Existing trailer files for API episode IDs 362, 366, 369, 371, and 373 | 79 phrase segments in the initial five-file inspection | Whole-second truncation was present before the fix | Duplicate starts occurred in IDs 366 and 369; the transcript text was retained. |
| Episode ID 369, retested against the current contract | 14 raw segments | 14 normalized cues; 0 overlaps; no duplicate starts in this response | Fractional start times were observed (e.g. 2.22 s, 2.78 s, 4.16 s). The source hash was unchanged. |
| Episode ID 362, final preview run | 14.550204 s; 7 raw segments; transcript 311 characters | 7 cues; 6 fractional starts; 0 duplicate starts; 0 overlaps | Audio SHA-256: `74fd810e95aa39b65deb396eacef57303f7f8974530b76229c7fd74da717d3fd`. API ID 362's artwork is labeled DC 346; internal IDs and public episode numbers differ. |

Final preview output SHA-256: `5b3df01e574bc5478a5000dc86c73667f1549f443f7b4c05b17727fe37199f04`; 2,603,753 bytes; 14.56 s; H.264/AAC; 1280×1280; SAR 1:1. The API returned HTTP 200 after the test, and no test checkpoint directory remained in persistent storage.

The MP4 was generated from the deployed API image (`sha256:2a4334b46cdaa93769c2c93685af1563a21cbfa43910c4e4292737c48364dd64`) in a temporary `/dev/shm` directory with one Groq transcription and the current local Feat-03 build. The image runs with a 768 MiB memory limit and one CPU. End-to-end transcription/render/validation took 59.1 seconds for this 14.55-second trailer; this number is not separated into render, encode, and validation stages.

An earlier bounded benchmark on the same API image and a 14.55-second trailer measured approximately 47.1 seconds for the base render (404,336 KiB peak), 15.0 seconds for the caption pass (374,144 KiB peak), 0.139 seconds for probing, and 1.12 seconds for full decode validation. The subtitle layout has since changed, so rerun the caption-stage measurement for final capacity evidence.

An attempted render for a 45-second input exceeded two minutes in the base-render stage and was stopped before completion. It did not produce a passing long-duration capacity result. The currently observed evidence therefore does **not** establish capacity for typical or long trailers or concurrent jobs.

## Human review and release gates

- **Human transcript/timing/visual review:** pending. The owner must review the final preview against the audio and confirm the phrase text, cue timing, wrapping, reserved space, waveform separation, and legibility.
- **Representative sample set:** incomplete. Include short, typical, and longer trailers and record audio hashes, human-reviewed reference text/timings, provider/model/contract, and machine metrics separately from human judgments.
- **Capacity:** incomplete. Measure the exact target image for representative lengths and record render time, peak memory, output validation, and bounded worker concurrency without stressing the production service.
- **Runtime gate:** incomplete. The current calibration evaluator still contains WhisperX/Wav2Vec-specific provenance and does not yet consume an accepted Groq calibration artifact. Do not disable the unsafe override until the Groq-specific fail-closed gate is implemented and evidence is accepted.
- **Retention:** no duration has been approved. Do not set a retention duration or delete candidates as part of this recertification.

The current preview is an untracked review artifact outside the repository; it is not a calibration approval record.
