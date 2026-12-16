# Feat-03 — Groq timed-caption recertification

**Current status: Feat-27 certification is active in production.** The owner approved the visual appearance and synchronization of DC336, DC357, and DC362-short. Exact-image serial capacity has been measured through the current longest trailer, the private evidence bundle is installed, and `TRAILER_CAPTION_UNSAFE_TEST_MODE=false`. Production image, measurements, and rollout checks are recorded in the Feat-27 section at the end of this report. Historical sections below describe the state at the time each earlier Feat-03/17/21–26 task completed; their prior deployment and configuration statements are snapshots, not the current setting.

## Current production state

- The active trailer transcript contract requests Groq word and phrase timestamps (`groq-verbose-json-word-timestamps/trailer-ms-v2`), currently model `whisper-large-v3-turbo`.
- The private evidence bundle is `/var/lib/dragaocareca/trailer-caption-evidence.json`, pinned to the exact active image digest; `TRAILER_CAPTION_UNSAFE_TEST_MODE=false`. `TRAILER_CANDIDATE_RETENTION_DAYS` remains unset.
- No database row, episode media, trailer candidate, or approved trailer was modified as part of certification. The production env file was backed up before the three caption-specific settings were updated.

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

- Owner-reviewed render coverage includes a short (~14.56 s), medium (45 s), and longer (84.92 s) real-audio trailer. Their human approval does not by itself produce independent word-error or timing-error measurements for the machine-validated calibration bundle.
- Feat-19 tested DC357/DC336 concurrently and found memory saturation/swap. Feat-21's older-image serial run reached the 768 MiB cap. Feat-24 later rendered the current maximum-length trailer serially on the VPS at ~387 MiB, without swap or limit/OOM events; Feat-25 confirmed it is the longest of 319 files currently stored. This supports serial rendering across the current inventory, but one observed VPS window does not prove peak-hour or concurrent headroom. Keep operational render concurrency at one.
- Human review of current DC357/DC336 real-audio previews and Feat-19's 14.56-second DC362 sample is complete; synthetic capacity captions remain separate from human-reviewed transcript references.
- Produce and install the evidence file and matching runtime image digest only after reference coverage and representative capacity evidence are sufficient.
- Do not disable the unsafe override: a production-approved calibration bundle with human-reviewed references, quantitative criteria, and representative memory margin is still absent. Keep renders serial. Feat-20 implements the owner's post-Save cleanup and successful-generation supersession cleanup. Age-based candidate retention remains unset as a separate optional policy for abandoned candidates; it is not part of the agreed post-Save cleanup behavior.

No deploy was performed. The VPS remained healthy, and no production media or data was modified.

## Feat-19 short sample and concurrent render evidence (2026-12-15)

The current image was used locally, with read-only input media and network-disabled render containers. Groq transcription for the short sample ran locally against the existing configured API development key; the temporary env file was removed after the request. No production job, database, media, candidate, or setting was changed.

### Short real-audio preview approved by owner

| Artwork label / API record | Source audio SHA-256 | Cover SHA-256 | Output SHA-256 | Duration | Transcript provenance | Validation |
|---|---:|---|---|---:|---|---|
| DC346 / API episode 362 | `74fd810e95aa39b65deb396eacef57303f7f8974530b76229c7fd74da717d3fd` | `ac771fd7aad6360f2b11bfa0d3a03cf874f1f7b36309bc1b6e0c67a2fc84c63d` | `e3e8aca356fb2b218a26576162e6ae0416bc13b3e58905b44bcdf08a178cf5d9` | 14.56 s | Groq `whisper-large-v3-turbo`, `groq-verbose-json-word-timestamps/trailer-ms-v2`; 5 phrase segments, 50 timed words | H.264 Main/AAC-LC, 1280×1280, 25 fps, yuv420p, SAR 1:1; full decode passed |

The generated review file is `E:\\Jhonatt\\Downloads\\Feat-19-Caption-Concurrency-2026-12-15\\DC362-short\\captioned.mp4`. The transcript is next to the video as `transcript.json`. The first phrase begins “Pesca de arrasto é quando você quer pegar uma coisa que tá muito no fundo.” The owner approved the sample on 2026-12-15.

### Concurrent capacity run

Two render containers ran at once from the production Compose resource shape (1 CPU and 768 MiB `mem_limit` per container; no explicit `memswap_limit` override), using the exact deployed image and the DC357/DC336 inputs above. Both full render and decode validations passed and output hashes match the previously owner-approved files.

| Sample | Duration | Output SHA-256 | Cgroup memory peak | `memory.max` events | OOM / OOM kill | Swap observation |
|---|---:|---|---:|---:|---:|---|
| DC357 | 45.00 s | `6ba1b9212701c1f6fe6e320779cc04789c4ac3ee207c569b22c2f16dc5414226` | 805,306,368 bytes (768 MiB cap) | 9,664 | 0 / 0 | 104,857,600 bytes observed late in the run |
| DC336 | 84.92 s | `906d6c63e2b13ee3b4795459148cee7bafe875784401ee568b3e0af8eff2105f` | 805,306,368 bytes (768 MiB cap) | 13,189 | 0 / 0 | 345,473,024 bytes observed near completion |

The pair completed in roughly 318 seconds on this local host. Both jobs reached their memory caps, generated thousands of `memory.max` events, and required swap; this does not establish useful concurrency headroom. The VPS's swap availability and its other running services were not measured as part of this isolated test. An exploratory 768 MiB run with swap explicitly disabled was OOM-killed; that was stricter than the current Compose declaration and is not the tabled result. A separate 2 GiB/container run also passed with the same output hashes and about 0.97 GiB cgroup peaks, but it does not reflect the deployed memory cap.

### Candidate lifecycle clarification

Every **Generate trailer** action snapshots the current cover, trailer audio, and transcript (when present), hashes those sources, and creates or reuses a private candidate identified by a unique candidate ID and version. Editing transcript/source and generating again creates a new candidate; the previously ready candidate stays available while rendering runs. When the newer candidate becomes ready, older unapproved ready/stale/superseded candidates are marked superseded where needed and their private files are queued for immediate cleanup. Candidates can also become `stale` if their source changes before completion. Separately, `TRAILER_CANDIDATE_RETENTION_DAYS` enables age-based cleanup for old `stale`/`superseded` records that have not already been cleaned. Approved candidates and candidates referenced by non-aborted promotion journals are protected. Cleanup rechecks status/references, verifies source/output hashes and the private directory path, and defers files currently in use.

Production leaves `TRAILER_CANDIDATE_RETENTION_DAYS` unset, so age-based cleanup is disabled; cleanup after a newer render succeeds remains active. Feat-20 additionally removes unselected candidate files after successful episode Save while preserving the candidate matching the committed canonical trailer and respecting cleanup references/leases. This work did not run cleanup or delete a production candidate. The owner-approved cleanup request is implemented; age cleanup remains a separate optional policy for candidates left behind when an episode is abandoned. Human review of representative outputs is complete, while the quantitative calibration bundle and representative capacity evidence remain open.


## Refreshed real-audio review samples — Feat-17 (2026-12-15; current production image)

The earlier Feat-17 samples were generated from an image that became stale after Feat-18. They are superseded by the samples below, rendered from exact production image `ghcr.io/jhonattlima/dragaocareca-admin-api@sha256:763d00b95cfa1cce856a81e4a13fc2f32fdfcc5034b9b718f3fecf261c452d43`. Transcription used Groq `whisper-large-v3-turbo` with `groq-verbose-json-word-timestamps/trailer-ms-v2`. Source media was read-only and rendering was local, isolated, and network-disabled. No production state changed.

| Artwork/sample | API episode | Source audio SHA-256 | Output SHA-256 | Bytes | Duration | Validation | Events / overlap |
|---|---:|---|---|---:|---:|---|---|
| DC357 | 373 | `9d4c35c81bf265b80786c62837ae571ec852119aa0389c0d57cafe74891cce80` | `6ba1b9212701c1f6fe6e320779cc04789c4ac3ee207c569b22c2f16dc5414226` | 7,553,598 | 45.00 s | H.264 Main/AAC-LC, 1280×1280, 25 fps, yuv420p, SAR 1:1; full decode passed | 20 static + 20 karaoke / 0 static overlaps |
| DC336 | 336 | `2df473e3e575f298a5f4661f54b447fc5ed39eaf65f55c50505cc6281f4eaa8e` | `906d6c63e2b13ee3b4795459148cee7bafe875784401ee568b3e0af8eff2105f` | 16,780,452 | 84.92 s | H.264 Main/AAC-LC, 1280×1280, 25 fps, yuv420p, SAR 1:1; full decode passed | 33 static + 33 karaoke / 0 static overlaps |

The DC357 render is byte-identical to the complete preview the owner approved for Feat-18. The owner also reviewed and approved DC336 wording, speech timing, and the interaction with lettering embedded in its cover. These are two accepted samples, not a comprehensive reference corpus. The DC336 review file is `E:\\Jhonatt\\Downloads\\Feat-17-Caption-Review-2026-12-15-current-image\\DC336\\captioned.mp4`; transcripts and JSON evidence are alongside it.

Both isolated serial renders completed without OOM, with cgroup memory peaking at the configured 768 MiB limit. These historical renders demonstrated success at one job, but no memory headroom or concurrent throughput. They did not justify disabling `TRAILER_CAPTION_UNSAFE_TEST_MODE`; Feat-23/24 later supplied improved serial headroom. Age-based retention is a separate policy and does not determine timed-caption certification.

## VPS resource inspection and serial current-image run — Feat-21 (2026-12-15)

The VPS was inspected read-only. At the observation time the host reported 3.8 GiB RAM total, 1.3 GiB used, 188 MiB free, 2.6 GiB buff/cache, and 2.5 GiB available; swap was 2.0 GiB total with 234 MiB in use. Memory PSI averages were 0.00 over 10/60/300 seconds. The combined API container was at 90.6 MiB / 768 MiB and 0.70% CPU. Its Docker limits are 805,306,368 bytes memory, 1,610,612,736 bytes memory+swap, and 1 CPU. These are point-in-time host/service observations, not a render-time peak or a guarantee under concurrent site traffic.

The Admin API blue-green workflow starts the candidate with background workers disabled. Promotion stops the old combined API container before recreating/enabling the new worker-enabled runtime. This prevents a release from intentionally running two trailer candidate workers at once; it does not guarantee headroom against unrelated host load or another accidentally enabled API replica.

One serial render was run locally from read-only DC336 inputs using the exact current image `ghcr.io/jhonattlima/dragaocareca-admin-api@sha256:763d00b95cfa1cce856a81e4a13fc2f32fdfcc5034b9b718f3fecf261c452d43`, with network disabled, output in container tmpfs, 1 CPU, 768 MiB memory, and 1,536 MiB total memory+swap (matching the VPS container's `HostConfig`). The 84.92-second captioned output passed full decode and was byte-identical to the owner-approved sample: 16,780,452 bytes, SHA-256 `906d6c63e2b13ee3b4795459148cee7bafe875784401ee568b3e0af8eff2105f`. Cgroup peak was exactly 805,306,368 bytes; `memory.events` recorded 60,353 `max` events and zero OOM/OOM-kill events. About 25 MiB swap was observed near completion. The render completed, but the peak at the cap means it demonstrated no memory margin. Do not enable concurrent caption renders based on this result.

No production render, environment change, deployment, candidate mutation, or media cleanup occurred. `TRAILER_CAPTION_UNSAFE_TEST_MODE=true` and unset `TRAILER_CANDIDATE_RETENTION_DAYS` remain unchanged. The Feat-20 save cleanup and superseded-candidate cleanup remain the active file lifecycle protections.

## Disk-backed output comparison — Feat-22 (2026-12-15)

To check whether Feat-21's tmpfs output inflated the memory peak, the same 84.92-second DC336 render was repeated locally with the exact current image and the same 1 CPU, 768 MiB memory, 1,536 MiB memory+swap, network-disabled, read-only-input setup. Only the output target changed: this run used a temporary disk-backed bind mount. The result passed full decode and was byte-identical to the approved sample: H.264 Main/AAC-LC, 1280×1280, 84.92 s; 16,780,452 bytes; SHA-256 `906d6c63e2b13ee3b4795459148cee7bafe875784401ee568b3e0af8eff2105f`.

Cgroup memory again peaked at exactly 805,306,368 bytes (768 MiB), with 12,303 `memory.max` events and zero OOM/OOM-kill events. Peak swap was 359,968,768 bytes (~343 MiB). Peak `memory.stat` categories were anon 795,586,560 bytes, file 21,794,816 bytes, shmem 0, and kernel 9,183,232 bytes. Disk-backed output did not lower peak memory; tmpfs was not the cause of cap saturation. The prior Feat-21 swap figure (~25 MiB) was an observed point-in-time value near completion, while this run captured the cgroup peak, so they are not directly comparable as peak-to-peak measurements.

Conclusion: a single render can complete under the configured cap without OOM, but there is still no demonstrated memory margin, production peak-load headroom, or concurrent capacity. Keep rendering serial and leave `TRAILER_CAPTION_UNSAFE_TEST_MODE=true`. No VPS render, production configuration, deployment, database/candidate/media mutation, or cleanup occurred.

## FFmpeg encoder-thread memory reduction — Feat-23 (2026-12-15)

The exact current API image (`ghcr.io/jhonattlima/dragaocareca-admin-api@sha256:763d00b95cfa1cce856a81e4a13fc2f32fdfcc5034b9b718f3fecf261c452d43`) was used for isolated, network-disabled renders with read-only media, one render at a time, 1 CPU, 768 MiB memory, and 1,536 MiB total memory+swap. Output was written to local disk. No VPS render or production state change occurred.

| Sample / option | Cgroup peak | Swap peak | `memory.max` / OOM | Output and validation |
|---|---:|---:|---:|---|
| Short approved DC362, baseline | 805,306,368 B (768 MiB) | 242,130,944 B | 2,597 / 0 | 2,651,756 B; approved hash `e3e8aca...`; full decode |
| Short DC362, filter-complex threads 1 | 805,306,368 B | 274,288,640 B | 1,669 / 0 | Same approved hash |
| Short DC362, filter threads 1 | 805,306,368 B | 209,440,768 B | 2,207 / 0 | Same approved hash |
| Short DC362, video encoder threads 1 | 458,317,824 B (~437 MiB) | 0 | 0 / 0 | 2,651,083 B; hash `80a968e...`; full decode |
| Long approved DC336, video encoder threads 1 | 501,284,864 B (~478 MiB) | 0 | 0 / 0 | 16,777,420 B; hash `d92bf2c...`; full decode |

The long result remained H.264 Main/AAC-LC, 1280×1280, yuv420p, SAR 1:1 and 84.924 s. It is 3,032 bytes (0.02%) smaller than the approved output. SSIM against the approved DC336 render was Y 0.996956, U 0.998014, V 0.998302, overall 0.997357; representative frame comparison was visually indistinguishable. The encoder thread bound is now applied to both waveform and timed-caption encodes in the Feat-23 API branch, with render profile revision 6 and verifier assertions for both builders. API typecheck and `verify:trailer-render-profile` passed locally.

This demonstrates useful memory headroom for one isolated render at tested durations up to 84.92 s. It does not certify host peak-load behavior or concurrent renders. The API change was subsequently merged and deployed through release run `49642133424`; Feat-24 records a separate serial render on that promoted image. Keep concurrency at one; `TRAILER_CAPTION_UNSAFE_TEST_MODE=true`, the evidence bundle gate, and unset age-retention policy remain unchanged. The memory optimization alone is not grounds to disable the unsafe override.

## Deployed-image serial render on VPS — Feat-24 (2026-12-15)

After Feat-23 release run `49642133424`, one isolated serial render was executed on the VPS using image `ghcr.io/jhonattlima/dragaocareca-admin-api@sha256:47b1784be7c8b1b01b1be3bb19356e4e2c343a50ad36ef0e5c5b94108760b3cb`. The approved DC336 trailer audio was copied to a temporary directory (SHA-256 matched `2df473e3e575f298a5f4661f54b447fc5ed39eaf65f55c50505cc6281f4eaa8e`); its cover and approved word-timed transcript were temporary copies too. The isolated container had no network, read-only input, 1 CPU, 768 MiB RAM, and 1,536 MiB total memory+swap. No production endpoint, candidate, DB row, setting, or media was changed.

| Stage | Duration | Result |
|---|---:|---|
| Waveform render | 292.543 s | Success |
| Timed-caption render | 93.664 s | Success |
| Full decode | 7.413 s | Success |

Final output: 16,777,987 bytes; SHA-256 `a9802d8351fe592f954de1a9a479d0effbed3590c4ec8dca119e706846c09843`; H.264 Main/AAC-LC, 1280×1280, yuv420p, SAR 1:1, duration 84.92 s. Container `memory.peak` was 405,782,528 bytes (~387 MiB), with zero swap, zero max events, zero OOM events, and exit 0. Host available RAM was ~2.65 GiB before, briefly reached a minimum of ~2.28 GiB during the run, then returned to ~2.65 GiB. Host PSI rose transiently during the render and receded after; host swap was ~234 MiB before and ~233 MiB afterward. The production API remained healthy and below 150 MiB in observed snapshots. `/health` reported the deployed commit ready with workers ready, and `https://feed.dragaocareca.com/` remained HTTP 200 with RSS content.

The temporary test container, copied inputs, and rendered outputs were removed. This is one serial run during the observed host-load window; it does not establish peak-time or concurrent capacity, nor does it satisfy the transcript-accuracy calibration gate. Keep render concurrency at one and `TRAILER_CAPTION_UNSAFE_TEST_MODE=true`. Age-retention policy remains unset as a separate optional cleanup policy.

## Current trailer duration coverage — Feat-25 (2026-12-15)

A read-only inventory of 319 production `trailer.mp3` files found the longest current audio at API episode 336: 84.924082 seconds. The next longest were episode 125 at 75.833469 seconds and episode 361 at 62.511020 seconds. DC336 was already rendered successfully in Feat-24 on the promoted image under the VPS resource limits. This confirms coverage of the current stored inventory only; it does not cap or reject longer future trailer uploads, nor prove peak-load or concurrent capacity. The owner-requested cleanup after Save is implemented; `TRAILER_CANDIDATE_RETENTION_DAYS` remains unset for the distinct optional case of abandoned candidates.


## Owner review follow-up — 2026-12-15 (Feat-26)

The owner watched the current-image previews for DC336, DC357, and DC362-short and said they looked acceptable. Occasional recognition errors in words will be corrected manually in the Admin UI transcript. This accepts the rendered appearance and observed synchronization for these three samples; it does not claim word-level reference transcription, measured corpus WER, or numeric onset/offset error. The owner found a 411-word review spreadsheet too laborious, so that spreadsheet is not a remaining action.

This feedback changed the human-review record. Feat-27 below supersedes the numeric word/timing metric requirement with a qualitative preview-review record plus objective provenance, cue-structure, and exact-image serial-capacity checks. No numeric speech-accuracy values are inferred from visual approval.

## Current decision and implementation — Feat-27 (2026-12-15)

The owner reviewed DC336, DC357, and DC362-short and accepted their rendered appearance and synchronization. Occasional word-recognition errors are corrected manually in the Admin UI transcript before regenerating the staged preview. The 411-word spreadsheet is not required, and this review is not represented as word-error-rate or numeric timing ground truth.

The runtime eligibility contract now accepts the review set only when its immutable sample hashes and reviewer/date metadata validate; it separately checks provider/model/contract and audio/transcript provenance, nonempty cues, positive monotonic non-overlapping cue intervals within audio duration, and an approved serial-capacity record for the exact running image. Rendering remains serial. Missing/malformed evidence, a digest mismatch, invalid cues, or a trailer longer than measured capacity produces the validated waveform-only trailer; it never blocks trailer generation or the operator's manual upload path. Transcript editing, staging preview, and explicit YouTube upload remain unchanged.

The exact immutable image has now been validated and activated in production. Its exact-image capacity run and production rollout are recorded below. Age-based candidate retention remains unrelated and unset.

## Exact-image certification and production activation — Feat-27 (2026-12-16)

The owner-approved qualitative review covers DC336 (long), DC357 (medium), and DC362-short. The owner accepted their appearance and synchronization; occasional recognition errors remain manual transcript edits in Admin UI. This is not a word-accuracy or numeric timing claim, and the 411-word annotation sheet is not required.

The exact promoted production image `ghcr.io/jhonattlima/dragaocareca-admin-api@sha256:dee06486124530f80bd367300f68b73acb146f5cbd954e017c07c9680cff9577` was run serially against read-only DC336 audio/cover/transcript inputs in a network-disabled container with 1 CPU, 768 MiB memory, swap disabled, and temporary output storage. It completed waveform rendering, timed-caption rendering, and full MP4 decode with exit 0. Output was H.264 Main/AAC-LC at 1280×1280, SAR 1:1, 84.92 s. The cgroup `memory.peak` was 412,459,008 bytes (about 393 MiB); `memory.swap.peak=0`, `memory.events oom_kill=0`, and Docker reported `OOMKilled=false`. This certifies one serial run through the longest trailer in the current 319-file inventory; it does not certify concurrent rendering or future trailers longer than 84.924082 s.

The evidence bundle was mounted and loaded by the same immutable image, and the Groq timed-caption quality gate returned `eligible_for_preview` with the exact image digest. The private bundle is installed at `/var/lib/dragaocareca/trailer-caption-evidence.json`. Its SHA-256 is `ced6f9749e2982836b3ceffc2e66e311744093d054ddfb28fb9e931d08b8632d`. Production config now sets `TRAILER_CAPTION_EVIDENCE_PATH` to this path, `TRAILER_CAPTION_RUNTIME_IMAGE_DIGEST` to the exact active digest, and `TRAILER_CAPTION_UNSAFE_TEST_MODE=false`. The environment file was backed up before the change. Only the combined Admin API container was recreated; a few requests were refused during startup, then runtime evidence readability and API `/ready` passed, and the feed returned HTTP 200. No database, episode, candidate, or production media was changed.

Keep caption rendering serial. Missing/mismatched evidence and longer-than-measured trailers continue to use the waveform-only fallback, so trailer generation remains available. `TRAILER_CANDIDATE_RETENTION_DAYS` remains unset; no age-based cleanup was introduced.
