---
feature: Feat-19-test-caption-concurrency-and-short-sample
date: 2026-12-15
status: owner-approved
---

# Feat-19 — Concurrent caption render and short sample evidence

## Scope and safety

Documentation/evidence only. The exact current production image was rendered locally in isolated containers. Transcription used the existing local development Groq credential; its temporary env file was removed after use. Trailer/cover inputs were read-only snapshots. No production API call, database, candidate, media, environment value, or deployment was changed.

## Concurrent render test

Image digest: `sha256:763d00b95cfa1cce856a81e4a13fc2f32fdfcc5034b9b718f3fecf261c452d43`.

Two renders ran at once with 1 CPU and 768 MiB memory each, matching `ops/docker-compose.admin-api.yml`. The local Docker Engine defaulted to a 1.5 GiB memory+swap allowance per container; production swap configuration was not inspected.

| Artwork | API episode | Duration | Output SHA-256 | Cgroup memory peak | `memory.max` events | OOM / OOM-kill | Swap observed |
|---|---:|---:|---|---:|---:|---:|---:|
| DC357 | 373 | 45.00 s | `6ba1b9212701c1f6fe6e320779cc04789c4ac3ee207c569b22c2f16dc5414226` | 805,306,368 bytes (768 MiB cap) | 9,664 | 0 / 0 | 104,857,600 bytes late-run |
| DC336 | 336 | 84.92 s | `906d6c63e2b13ee3b4795459148cee7bafe875784401ee568b3e0af8eff2105f` | 805,306,368 bytes (768 MiB cap) | 13,189 | 0 / 0 | 345,473,024 bytes near completion |

Both media files passed full output probing and decode; the hashes match the previously approved outputs. Pair wall time was about 318 seconds. Both containers saturated their memory caps and had thousands of `memory.max` events. The run completed using swap without OOM, so concurrency did complete locally but has no measured memory headroom. This is not a production VPS capacity certification: VPS swap and other-service memory pressure were not measured. The deployment Compose does not specify a `memswap_limit`; local engine defaults may differ from the VPS. A no-swap 768 MiB experiment was OOM-killed. A separate 2 GiB/container run passed at about 0.97 GiB peak but does not match deployment limits.

## Short human-review sample

- Video: `E:\Jhonatt\Downloads\Feat-19-Caption-Concurrency-2026-12-15\DC362-short\captioned.mp4`.
- Artwork label DC346; API episode ID 362; 14.56 seconds.
- Audio SHA-256 `74fd810e95aa39b65deb396eacef57303f7f8974530b76229c7fd74da717d3fd`.
- Cover SHA-256 `ac771fd7aad6360f2b11bfa0d3a03cf874f1f7b36309bc1b6e0c67a2fc84c63d`.
- MP4 SHA-256 `e3e8aca356fb2b218a26576162e6ae0416bc13b3e58905b44bcdf08a178cf5d9`.
- Groq model `whisper-large-v3-turbo`; contract `groq-verbose-json-word-timestamps/trailer-ms-v2`; 5 transcript phrases and 50 timed words. Full decode passed at H.264 Main/AAC-LC, 1280×1280, 25 fps, yuv420p, SAR 1:1.
- Transcript and a still at 1 second are alongside the video. The owner approved the sample on 2026-12-15.

## Candidate lifecycle

**Generate trailer** snapshots and hashes the source cover, trailer audio, and transcript, then creates/reuses a private candidate ID/version. The previous ready candidate remains available while the new render runs. Once a newer candidate becomes ready, older unapproved ready/stale/superseded files are queued for immediate cleanup; approved decisions and non-aborted promotion journals protect candidates. Source changes during a job can mark that candidate `stale`. Separately, configured `TRAILER_CANDIDATE_RETENTION_DAYS` age-cleans old `stale`/`superseded` records that remain. Cleanup revalidates the candidate ID/path/status/references, source/output SHA-256, and active file use. It runs at worker bootstrap, after candidate processing, and after episode deletion.

Production leaves `TRAILER_CANDIDATE_RETENTION_DAYS` unset, so age-based retention is disabled; normal cleanup of superseded files after a successful newer render remains active. This work did not run cleanup or delete candidates.

## Remaining recertification gates

The short-sample review gate is closed. Before declaring concurrent rendering safe in production, verify VPS swap and run equivalent resource measurement against actual host constraints. Age-retention duration remains a separate owner decision. Keep `TRAILER_CAPTION_UNSAFE_TEST_MODE=true` and retention unset for now.

## Validation

Exact-image full decode passed for all three runs. Documentation was cross-checked against `src/services/trailer-candidate-file-cleanup.service.ts`, `src/database/repositories/trailer-candidate.repository.ts`, `src/workers/trailer-candidate.worker.ts`, `src/worker-bootstrap.ts`, `src/routes/episodes.routes.ts`, and `ops/docker-compose.admin-api.yml`. Run `git diff --check` before commit.
