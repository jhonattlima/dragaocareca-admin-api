---
feature: Feat-17-refresh-groq-caption-review-samples
date: 2026-12-15
status: awaiting-owner-review
---

# Feat-17 — Refreshed caption review samples

Both samples were regenerated from the exact current production image `ghcr.io/jhonattlima/dragaocareca-admin-api@sha256:763d00b95cfa1cce856a81e4a13fc2f32fdfcc5034b9b718f3fecf261c452d43`, using the live Groq timestamp contract. Source media was read-only; rendering used an isolated local container with networking disabled. No production state or configuration changed.

| Sample | Source audio SHA-256 | Output SHA-256 | Bytes | Duration | Validation | Caption events / overlap |
|---|---|---|---:|---:|---|---|
| DC357 | `9d4c35c81bf265b80786c62837ae571ec852119aa0389c0d57cafe74891cce80` | `6ba1b9212701c1f6fe6e320779cc04789c4ac3ee207c569b22c2f16dc5414226` | 7,553,598 | 45.00 s | H.264 Main/AAC-LC, 1280×1280, 25 fps, yuv420p, SAR 1:1; full decode passed | 20 static + 20 karaoke / 0 static overlaps |
| DC336 | `2df473e3e575f298a5f4661f54b447fc5ed39eaf65f55c50505cc6281f4eaa8e` | `906d6c63e2b13ee3b4795459148cee7bafe875784401ee568b3e0af8eff2105f` | 16,780,452 | 84.92 s | H.264 Main/AAC-LC, 1280×1280, 25 fps, yuv420p, SAR 1:1; full decode passed | 33 static + 33 karaoke / 0 static overlaps |

The DC357 output hash is byte-identical to the owner-approved Feat-18 preview, so it is accepted. Only DC336 remains for owner review. Its cover has text in the reserved caption zone, and its generated wording should be checked against speech; technical decode and no-overlap checks do not validate transcript accuracy.

Windows review path for the outstanding sample:

- `E:\Jhonatt\Downloads\Feat-17-Caption-Review-2026-12-15-current-image\DC336\captioned.mp4`

The DC357 file is at `E:\Jhonatt\Downloads\Feat-17-Caption-Review-2026-12-15-current-image\DC357\captioned.mp4`. Both transcripts and evidence JSON are in their corresponding sample folders.

Each render was serial and capped at 1 CPU / 768 MiB. Both completed with no OOM, but each reached the 768 MiB memory ceiling. This supports successful serial rendering for these samples; it does not establish memory headroom, concurrent throughput, or blue/green capacity. No concurrency or longer-duration claim is made.

Production `TRAILER_CAPTION_UNSAFE_TEST_MODE` and retention configuration were not changed. Those remain separate release gates after human review and representative capacity evidence.
