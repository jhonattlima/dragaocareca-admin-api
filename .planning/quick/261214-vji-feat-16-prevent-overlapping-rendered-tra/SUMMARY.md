---
feature: Feat-16-fix-overlapping-trailer-captions
date: 2026-12-14
status: in-progress
---

# Feat-16 — Prevent overlapping rendered trailer captions

## Implementation

`buildTrailerAssCaptions` now sorts emitted cards by start time and clips every card against the next card's centisecond-rounded start, leaving at least one frame at the current profile's frame rate. Cards with no positive visible interval are omitted. Source transcript text and word-level karaoke timings remain unchanged.

The trailer render-profile verifier parses generated ASS dialogue times and checks overlapping neighboring phrases and wrapped long phrases.

## Verification so far

- `npm run typecheck` — passed.
- `npm run verify:trailer-render-profile` — passed, including the API build.
- `git diff --check` — passed.
- Real local evaluation render from episode 355 / DC339 cover: 24 rendered cards, zero overlapping pairs, one-frame gap; MP4 is square 1280×1280 at 25 fps, 50.32 seconds with audio. Visual review confirms fixed caption placement and karaoke color fill.
- Windows review file: `E:\Jhonatt\Downloads\Feat-16-Caption-Overlap-Review\DC355-Feat16-no-overlap.mp4`.
- No production database rows or production media were changed.

## Delivery

PR, CI/CD promotion, and production health/feed checks remain pending.
