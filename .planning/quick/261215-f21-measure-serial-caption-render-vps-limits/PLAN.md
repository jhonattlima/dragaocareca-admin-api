---
feature: Feat-21-measure-serial-caption-render-vps-limits
date: 2026-12-15
status: complete
---

# Feat-21 — Measure a serial caption render under VPS container limits

## Goal

Check whether one representative long trailer render completes on the exact current production image when constrained to the active VPS container's CPU, memory, and memory+swap settings. Inspect current VPS capacity without writing to production.

## Scope and safety

- Reuse read-only DC336 source media copied for prior caption review.
- Render locally with the current immutable API image, network disabled, and temporary output in container tmpfs.
- Inspect VPS memory, swap, pressure, and API limits/usage read-only.
- Do not start a render on the VPS, deploy, edit environment, mutate candidates/database/media, or change retention/unsafe-mode settings.

## Acceptance

- Capture image digest, duration, output validation/hash, cgroup peak/limit events, OOM, and swap observation.
- Compare configured VPS host/container observations and blue-green worker topology.
- State the operational concurrency conclusion and remaining owner-controlled retention decision.
