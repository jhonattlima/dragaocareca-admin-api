---
feature: Feat-17-refresh-groq-caption-review-samples
date: 2026-12-15
status: awaiting-owner-review
---

# Feat-17 — Refresh Groq caption review samples

## Goal

Provide current, real-audio previews for owner review after the participant-name/casing and overlap fixes shipped.

## Boundaries

- Reuse the deployed Groq timestamp contract and caption renderer from the immutable production API image.
- Read sample audio/artwork from production media without changing the VPS, DB, candidates, or environment.
- Do not change unsafe mode, retention, or duration handling.
- Record media validation and hashes; do not treat codec/decode checks as proof of transcript accuracy.

## Acceptance

- Two previews covering about 45 s and 85 s are accessible on Windows.
- Both pass full decode and metadata checks; generated caption events have no overlap.
- Owner reviews word accuracy and synchronization before this evidence is treated as human-approved.

## Verification

See [SUMMARY.md](SUMMARY.md) and [`docs/feat-03-groq-caption-recertification.md`](../../../docs/feat-03-groq-caption-recertification.md).
