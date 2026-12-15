---
feature: Feat-23-profile-and-reduce-ffmpeg-caption-memory
date: 2026-12-15
status: complete
---

# Feat-23 — Profile and reduce FFmpeg timed-caption render memory

API-owned investigation and bounded render optimization for the current FFmpeg waveform and timed-caption path. The exact current image and approved local DC336/DC362 media were used with network disabled, read-only inputs, serial execution, and the production container CPU/memory/swap limits.

Capture process RSS and cgroup categories by render stage. Filter-thread limits did not lower peak memory. A single video encoder thread reduced the short sample peak from the 768 MiB cap to 458,317,824 bytes and the long 84.92-second sample peaked at 501,284,864 bytes, with zero swap, limit events, or OOM. Both outputs passed decode and retained H.264/AAC square-video contract; DC336 SSIM against the approved file was 0.997357 and representative frames were visually indistinguishable. The API now applies `-threads:v 1` to both waveform and caption encodes and increments profile revision to 6. `npm run typecheck` and `npm run verify:trailer-render-profile` passed. This is serial isolated evidence, not a concurrent/peak-host capacity certification. Do not change VPS settings, production candidates/data/media, unsafe mode, or retention. Release only through the API PR's normal CI/CD workflow.
