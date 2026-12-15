---
feature: Feat-22-compare-disk-backed-caption-memory
date: 2026-12-15
status: complete
---

# Feat-22 — Disk-backed caption render comparison

The 84.92-second DC336 sample was rendered locally from read-only inputs using the exact current API image (`ghcr.io/jhonattlima/dragaocareca-admin-api@sha256:763d00b95cfa1cce856a81e4a13fc2f32fdfcc5034b9b718f3fecf261c452d43`) with networking disabled and the VPS container limits: 1 CPU, 768 MiB memory, and 1,536 MiB total memory+swap. Output used a disk-backed bind mount.

The output passed full decode and matched the approved file byte-for-byte: 16,780,452 bytes, SHA-256 `906d6c63e2b13ee3b4795459148cee7bafe875784401ee568b3e0af8eff2105f`; H.264 Main/AAC-LC, 1280×1280, 84.92 s. Cgroup memory peaked at 805,306,368 bytes (768 MiB); `memory.max` events: 12,303; OOM/OOM-kill: zero. Swap peak: 359,968,768 bytes (~343 MiB). Peak categories: anon 795,586,560 bytes, file 21,794,816 bytes, shmem 0, kernel 9,183,232 bytes. Disk-backed output did not reduce cap saturation compared with tmpfs.

Keep rendering serial. This result shows completion without OOM but no capacity margin or peak-load headroom. Keep `TRAILER_CAPTION_UNSAFE_TEST_MODE=true`; age-retention remains unset pending an owner decision. No production state changed. `git diff --check` passed; no runtime test or deployment was needed for this evidence-only package.
