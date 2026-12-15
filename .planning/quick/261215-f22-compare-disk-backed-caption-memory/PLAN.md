---
feature: Feat-22-compare-disk-backed-caption-memory
date: 2026-12-15
status: complete
---

# Feat-22 — Compare disk-backed and tmpfs caption-render memory

This API-owned render workflow is measured with the exact current image and production container resource limits. Inputs stay read-only, networking is disabled, and output uses a temporary local disk-backed mount to match production storage more closely. No live VPS render, data mutation, deployment, or setting change is in scope.

Acceptance requires full media decode, identical output to the approved DC336 sample, and cgroup category/peak/swap/OOM evidence that can be compared with Feat-21.

## Result

The disk-backed output completed and passed full decode. It is byte-identical to the approved sample (16,780,452 bytes; SHA-256 `906d6c63e2b13ee3b4795459148cee7bafe875784401ee568b3e0af8eff2105f`). Cgroup memory peaked at 805,306,368 bytes (768 MiB cap); `memory.events` recorded 12,303 `max` events and zero OOM/OOM-kill events. Swap peaked at 359,968,768 bytes (~343 MiB). Disk-backed output did not materially reduce the peak compared with tmpfs. No production state changed.
