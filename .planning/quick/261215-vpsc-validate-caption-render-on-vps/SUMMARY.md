# Feat-24 — Validate serial timed-caption render on VPS

Date: 2026-12-15  
Repository: dragaocareca-admin-api  
Status: Complete.

## VPS validation

- Deployed image: `ghcr.io/jhonattlima/dragaocareca-admin-api@sha256:47b1784be7c8b1b01b1be3bb19356e4e2c343a50ad36ef0e5c5b94108760b3cb` (release commit `a0dff4536b30ab15b3a264338837d089910fc344`).
- Approved DC336 trailer audio copy matched SHA-256 `2df473e3e575f298a5f4661f54b447fc5ed39eaf65f55c50505cc6281f4eaa8e`; cover and timed transcript were also copied to temporary inputs.
- Network-disabled isolated container; read-only inputs; 1 CPU; 768 MiB memory; 1,536 MiB total memory+swap.
- Waveform 292.543 s; timed-caption encoding 93.664 s; full decode 7.413 s.
- `memory.peak`: 405,782,528 bytes (~387 MiB), zero swap, zero memory max/OOM events; container exit 0.
- Host available RAM was ~2.65 GiB before and after, transient minimum ~2.28 GiB. Memory PSI increased transiently and receded. Host swap was ~234 MiB before and ~233 MiB afterward.
- Output SHA-256 `a9802d8351fe592f954de1a9a479d0effbed3590c4ec8dca119e706846c09843`, 16,777,987 bytes, H.264 Main/AAC-LC, 1280×1280, yuv420p, SAR 1:1, 84.92 s; full decode passed.
- Production API stayed healthy (<150 MiB in observed snapshots); `/health` reported the deployed commit ready with workers ready. Feed root returned 200 RSS after the run.
- Temporary container, copies, and outputs were deleted. Production media/database/candidates/configuration were untouched.

This is a single serial observation, not peak-time/concurrent capacity or transcript accuracy certification. Keep render concurrency at one, unsafe mode enabled, and age retention unset.
