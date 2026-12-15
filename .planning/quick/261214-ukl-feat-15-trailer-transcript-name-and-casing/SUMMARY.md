---
feature: Feat-15-trailer-transcript-name-and-casing
date: 2026-12-14
status: complete
---

# Feat-15 — Trailer transcript normalization implemented

Added a trailer-only Groq prompt for participant spellings and Portuguese punctuation/casing, plus deterministic normalization for the known `Troar`/`Brown` aliases, canonical participant-name casing, punctuation spacing, and capitalization at timestamped phrase boundaries. Word timing text is canonicalized in parallel so the display transcript continues to match the private timing sidecar. Speaker diarization and per-speaker colors are out of scope.

`npm run typecheck`, `npm run build`, and `git diff --check` passed. No tests were added or run. No live Groq request or production change was made. PR and release remain separate delivery steps.
