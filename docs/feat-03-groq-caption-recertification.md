# Feat-03 — Groq timed-caption recertification (interim evidence)

**Status: INTERIM — the current 45 s and 84.92 s samples have owner approval.** Broader reference-corpus coverage, representative capacity evidence, and retention policy remain open. This does not authorize changing production settings.

## Production state

- The active trailer transcript contract requests Groq word and phrase timestamps (`groq-verbose-json-word-timestamps/trailer-ms-v2`), currently model `whisper-large-v3-turbo`.
- Production still has `TRAILER_CAPTION_UNSAFE_TEST_MODE=true`; no calibration artifact or runtime image digest has been installed. `TRAILER_CANDIDATE_RETENTION_DAYS` remains unset.
- No production database row, episode media, trailer candidate, approved trailer, environment value, or retention policy was changed.

## Feat-03 implementation on this branch

- Preserve millisecond cue starts and per-word start/end times, deterministically combine duplicate phrase starts, clamp cue ends, and retain recognized text.
- Render each Groq phrase as its own ASS event, but drive karaoke fill word by word from Groq timing rather than stretching the fill across the phrase's inferred end. Keep bounded wrapping and safe margins below the waveform.
- Use the same 75 pt caption size throughout. Split phrases that exceed the reserved two-line area into consecutive timed cards instead of shrinking the text. Anchor one- and two-line cards to the same vertical center in the reserved caption area. Use white unfilled text and red karaoke fill; profile revision is 4.
- Keep audio-bound word timing in a private candidate sidecar and copy it into transcript-edit revisions. Existing candidates without this evidence recover word times from Groq once when regenerated, then retain the sidecar.
- Replace the active WhisperX/Wav2Vec calibration evaluator with a Groq-specific contract. The retired WhisperX alignment service and its synthetic fixtures have been removed.
- Persist transcript provider, model ID, and timestamp-contract version in additive SQLite columns. Existing candidate rows migrate with null provenance and cannot be treated as Groq-certified.
- Load an owner-reviewed evidence bundle from a private file configured by `TRAILER_CAPTION_EVIDENCE_PATH`. The runtime also requires `TRAILER_CAPTION_RUNTIME_IMAGE_DIGEST` to exactly match the capacity record. Missing, malformed, legacy, mismatched, or unapproved evidence fails closed to waveform-only output.
- The evidence bundle must include Groq provider/model/contract, reference-set ID and SHA-256, sample count, reviewer/date, observed corpus WER/coverage/timing error, acceptance thresholds, exact runtime image digest, peak memory, maximum duration/input size, and tested concurrency. The parser requires the observed corpus metrics to satisfy the recorded thresholds. No real thresholds or values have been invented on this branch.
- Per-candidate gating additionally checks transcript-vs-cue token coverage/word error, cue ordering, overlap, duration bounds, source size, provider/model/contract provenance, and exact runtime image digest. Human timing measurements are corpus-level because no human ground-truth exists for every future trailer.
- No machine-validated calibration evidence bundle is accepted yet. The unsafe override remains available for the existing production behavior; turning it off without an installed, matching evidence bundle keeps output on waveform-only fallback.

## VPS sample observations

These remain machine observations, not human-reviewed references:

| Input | Groq output | Normalization | Notes |
|---|---:|---:|---|
| Existing trailer files for API episode IDs 362, 366, 369, 371, and 373 | 79 phrase segments in the initial five-file inspection | Whole-second truncation was present before the precision fix | Duplicate starts occurred in IDs 366 and 369. |
| Episode ID 369, retested against the current contract | 14 raw segments | 14 normalized cues; 0 overlaps; fractional starts observed | Source hash was unchanged. |
| Episode ID 362, final preview run | 14.550204 s; 7 raw segments; transcript 311 characters | 7 cues; 6 fractional starts; 0 duplicate starts; 0 overlaps | Audio SHA-256: `74fd810e95aa39b65deb396eacef57303f7f8974530b76229c7fd74da717d3fd`. Artwork label is public DC346; internal API ID differs. |

Final preview SHA-256: `5b3df01e574bc5478a5000dc86c73667f1549f443f7b4c05b17727fe37199f04`; 2,603,753 bytes; 14.56 s; H.264/AAC; 1280×1280; SAR 1:1. End-to-end transcription/render/validation took 59.1 s for this short trailer. The artifact is local and untracked.

### Bounded capacity runs on the deployed image

Both runs used image `sha256:2a4334b46cdaa93769c2c93685af1563a21cbfa43910c4e4292737c48364dd64`, with the final branch renderer mounted read-only, one CPU, 768 MiB memory, network disabled, source episode directory read-only, and all output in container `tmpfs`. One render job ran at a time. Captions were synthetic phrases for render-load measurement only; these are not Groq accuracy or human-reference results.

| Internal episode ID | Audio SHA-256 | Duration | Base render | Caption render | Decode validation | Output bytes / SHA-256 | Container memory peak |
|---|---|---:|---:|---:|---:|---|---:|
| 366 | `b8df17ef1fcf32a2f965f7c1dac7bd14f0b5332cd444e0de763a15284625ef5e` | 16.326531 s | 57.37 s | 15.53 s | 1.40 s | 2,938,390 / `6c3e9d7a005ec9ae22834512aa12ce46c81acdf8a17748552b52bdb013915b61` | 398,307,328 bytes |
| 373 | `9d4c35c81bf265b80786c62837ae571ec852119aa0389c0d57cafe74891cce80` | 44.982857 s | 161.06 s | 39.94 s | 3.92 s | 6,897,399 / `46c9cf7ec71e26f54585a7595419927e76a8594c4fe558d28ca89dfdfa43fd57` | 402,223,104 bytes |
| 371 (longest found) | `b69a46307a52c539d30bd73aed7e64c50272f8da1262a8e3eb192e8e9d65aa33` | 51.826939 s | 198.27 s | 55.48 s | 6.42 s | 7,733,818 / `a3589d41632f53a3c870a9911c57f9bae37370ad1d91d1c9482477ba2f11c39e` | 414,244,864 bytes |
| 371 (longest found) | `b69a46307a52c539d30bd73aed7e64c50272f8da1262a8e3eb192e8e9d65aa33` | 51.826939 s | 198.27 s | 55.48 s | 6.42 s | 7,733,818 / `a3589d41632f53a3c870a9911c57f9bae37370ad1d91d1c9482477ba2f11c39e` | 414,244,864 bytes |

All three outputs validated as H.264 Main/AAC, 1280×1280, SAR 1:1, and decoded without errors. The 45-second and 51.8-second runs completed within their per-process renderer timeout. A prior safety-capped run stopped at 180 seconds; its timeout was shorter than the worker limit and was inconclusive. The 51.8-second run took about 260 seconds across base render, caption render, and decode validation, excluding Groq transcription and small probe steps. This supports serial rendering for tested durations up to 51.8 s under the current 768 MiB/one-CPU container limit. It does not establish multi-job or multi-replica capacity, durations longer than the longest existing sample, or end-to-end Groq latency. The worker processes one pending candidate at a time per API process; concurrency beyond one was not tested.

The separate earlier stage RSS measurements (base 404,336 KiB, captions 374,144 KiB, decode validation 76,080 KiB) predate the final caption layout and are superseded for this capacity sample by the isolated container peaks above.

## Verification completed

- `npm run build`
- `npm run verify:transcript-quality`
- `npm run verify:trailer-worker-transcription`
- `npm run verify:trailer-caption-quality`
- `npm run verify:trailer-candidate-captions`
- The owner approved the word-level synchronization preview, requested a uniform font size and white text with red fill, then requested a fixed vertical position for one- and two-line captions. Profile revision 4 centers every card at y=1143 in the reserved caption area. Preview: `/tmp/dc-groq-word-karaoke-v4/DC362-Groq-word-karaoke-fixed-height.mp4`, SHA-256 `c582bf1550a6c2087f62be8c17b252b52c4e719a5671ed9ce11c28d0809caae4`, 2,461,499 bytes, 14.56 s, H.264/AAC, 1280×1280, SAR 1:1. One- and two-line frames were inspected and share the same center point. Profile revision 3's white/red render is `/tmp/dc-groq-word-karaoke-v3/DC362-Groq-word-karaoke-preview-white-red.mp4`, SHA-256 `61897ed5d9bc239ff2481a2fe63f4f33e0d743da0c8986656865f23d05748fe7`. The previous black-fill preview remains at `/tmp/dc-groq-word-karaoke-v3/DC362-Groq-word-karaoke-preview-white-black.mp4`, SHA-256 `000648eedd95eee9d2c393e083aa1b9e6dea66adbdd21b414951a3715db65964`. The candidate evidence gate, unsafe-mode setting, and VPS media were not changed.

The fake-only candidate test confirms the accepted synthetic evidence path, fallback when the artifact is absent, provenance/digest mismatch rejection, malformed timing rejection, and additive SQLite migration. These fixtures are not production calibration evidence.

## Remaining gates

- Expand the reference set if short, typical, and longer samples are required; current owner-reviewed coverage is 45 s and 84.92 s.
- Extend capacity evidence beyond 51.8 seconds only if longer trailers are expected, and decide whether deployment ever runs more than one API replica; current measurements cover one worker at concurrency one.
- Human review of current DC357/DC336 real-audio previews is complete; synthetic capacity captions remain separate from human-reviewed transcript references.
- Produce and install the evidence file and matching runtime image digest only after reference coverage and representative capacity evidence are sufficient.
- Do not disable the unsafe override or set candidate retention until representative coverage and capacity gates pass and retention safeguards/duration are separately decided.

No deploy was performed. The VPS remained healthy, and no production media or data was modified.


## Refreshed real-audio review samples — Feat-17 (2026-12-15; current production image)

The earlier Feat-17 samples were generated from an image that became stale after Feat-18. They are superseded by the samples below, rendered from exact production image `ghcr.io/jhonattlima/dragaocareca-admin-api@sha256:763d00b95cfa1cce856a81e4a13fc2f32fdfcc5034b9b718f3fecf261c452d43`. Transcription used Groq `whisper-large-v3-turbo` with `groq-verbose-json-word-timestamps/trailer-ms-v2`. Source media was read-only and rendering was local, isolated, and network-disabled. No production state changed.

| Artwork/sample | API episode | Source audio SHA-256 | Output SHA-256 | Bytes | Duration | Validation | Events / overlap |
|---|---:|---|---|---:|---:|---|---|
| DC357 | 373 | `9d4c35c81bf265b80786c62837ae571ec852119aa0389c0d57cafe74891cce80` | `6ba1b9212701c1f6fe6e320779cc04789c4ac3ee207c569b22c2f16dc5414226` | 7,553,598 | 45.00 s | H.264 Main/AAC-LC, 1280×1280, 25 fps, yuv420p, SAR 1:1; full decode passed | 20 static + 20 karaoke / 0 static overlaps |
| DC336 | 336 | `2df473e3e575f298a5f4661f54b447fc5ed39eaf65f55c50505cc6281f4eaa8e` | `906d6c63e2b13ee3b4795459148cee7bafe875784401ee568b3e0af8eff2105f` | 16,780,452 | 84.92 s | H.264 Main/AAC-LC, 1280×1280, 25 fps, yuv420p, SAR 1:1; full decode passed | 33 static + 33 karaoke / 0 static overlaps |

The DC357 render is byte-identical to the complete preview the owner approved for Feat-18. The owner also reviewed and approved DC336 wording, speech timing, and the interaction with lettering embedded in its cover. These are two accepted samples, not a comprehensive reference corpus. The DC336 review file is `E:\\Jhonatt\\Downloads\\Feat-17-Caption-Review-2026-12-15-current-image\\DC336\\captioned.mp4`; transcripts and JSON evidence are alongside it.

Both isolated serial renders completed without OOM, with cgroup memory peaking at the configured 768 MiB limit. The renders demonstrate success at one job under that cap, but no memory headroom, concurrent throughput, or blue/green capacity. They do not justify disabling `TRAILER_CAPTION_UNSAFE_TEST_MODE` or setting retention. Those production settings remain unchanged pending representative capacity evidence and a retention decision.
