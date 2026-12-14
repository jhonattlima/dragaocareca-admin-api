# Feat-03 — Groq timed-caption recertification (interim evidence)

**Status: DRAFT — human reference review and representative capacity measurements are still required.** This document does not approve timed captions or production settings.

## Production state

- The active trailer transcript contract uses Groq timestamped phrase segments, currently model `whisper-large-v3-turbo`.
- Production still has `TRAILER_CAPTION_UNSAFE_TEST_MODE=true`; no calibration artifact or runtime image digest has been installed. `TRAILER_CANDIDATE_RETENTION_DAYS` remains unset.
- No production database row, episode media, trailer candidate, approved trailer, environment value, or retention policy was changed.

## Feat-03 implementation on this branch

- Preserve millisecond cue starts, deterministically combine duplicate starts, clamp cue ends, and retain recognized text.
- Render each Groq phrase as its own ASS event, with bounded wrapping and safe margins below the waveform.
- Replace the active WhisperX/Wav2Vec calibration evaluator with a Groq-specific contract. The retired WhisperX alignment service and its synthetic fixtures have been removed.
- Persist transcript provider, model ID, and timestamp-contract version in additive SQLite columns. Existing candidate rows migrate with null provenance and cannot be treated as Groq-certified.
- Load an owner-reviewed evidence bundle from a private file configured by `TRAILER_CAPTION_EVIDENCE_PATH`. The runtime also requires `TRAILER_CAPTION_RUNTIME_IMAGE_DIGEST` to exactly match the capacity record. Missing, malformed, legacy, mismatched, or unapproved evidence fails closed to waveform-only output.
- The evidence bundle must include Groq provider/model/contract, reference-set ID and SHA-256, sample count, reviewer/date, observed corpus WER/coverage/timing error, acceptance thresholds, exact runtime image digest, peak memory, maximum duration/input size, and tested concurrency. The parser requires the observed corpus metrics to satisfy the recorded thresholds. No real thresholds or values have been invented on this branch.
- Per-candidate gating additionally checks transcript-vs-cue token coverage/word error, cue ordering, overlap, duration bounds, source size, provider/model/contract provenance, and exact runtime image digest. Human timing measurements are corpus-level because no human ground-truth exists for every future trailer.
- No evidence artifact is accepted yet. The unsafe override remains available for the existing production behavior; turning it off without an installed, matching evidence bundle keeps output on waveform-only fallback.

## VPS sample observations

These remain machine observations, not human-reviewed references:

| Input | Groq output | Normalization | Notes |
|---|---:|---:|---|
| Existing trailer files for API episode IDs 362, 366, 369, 371, and 373 | 79 phrase segments in the initial five-file inspection | Whole-second truncation was present before the precision fix | Duplicate starts occurred in IDs 366 and 369. |
| Episode ID 369, retested against the current contract | 14 raw segments | 14 normalized cues; 0 overlaps; fractional starts observed | Source hash was unchanged. |
| Episode ID 362, final preview run | 14.550204 s; 7 raw segments; transcript 311 characters | 7 cues; 6 fractional starts; 0 duplicate starts; 0 overlaps | Audio SHA-256: `74fd810e95aa39b65deb396eacef57303f7f8974530b76229c7fd74da717d3fd`. Artwork label is public DC346; internal API ID differs. |

Final preview SHA-256: `5b3df01e574bc5478a5000dc86c73667f1549f443f7b4c05b17727fe37199f04`; 2,603,753 bytes; 14.56 s; H.264/AAC; 1280×1280; SAR 1:1. End-to-end transcription/render/validation took 59.1 s for this short trailer. The artifact is local and untracked.

An earlier benchmark on the same deployed image measured about 47.1 s for base render (404,336 KiB peak RSS), 15.0 s for caption pass (374,144 KiB), 0.139 s for probing, and 1.12 s for decode validation. The subtitle layout changed afterward, so the caption stage needs a fresh measurement. A 45-second base render exceeded two minutes and was stopped; typical/long capacity and concurrency remain uncertified.

## Verification completed

- `npm run build`
- `npm run verify:transcript-quality`
- `npm run verify:trailer-worker-transcription`
- `npm run verify:trailer-caption-quality`
- `npm run verify:trailer-candidate-captions`

The fake-only candidate test confirms the accepted synthetic evidence path, fallback when the artifact is absent, provenance/digest mismatch rejection, malformed timing rejection, and additive SQLite migration. These fixtures are not production calibration evidence.

## Remaining gates

- Owner review of the actual preview: phrase text, timing against audio, line breaks, waveform separation, and legibility.
- Build a representative human-reviewed reference set with short, typical, and longer trailer samples.
- Re-measure the final renderer and capacity on the exact immutable API image with bounded concurrency.
- Produce and install the evidence file and matching runtime image digest only after the reference review passes.
- Do not disable the unsafe override or set candidate retention until those gates pass and retention safeguards/duration are separately decided.

No deploy was performed. The VPS remained healthy, and no production media or data was modified.
