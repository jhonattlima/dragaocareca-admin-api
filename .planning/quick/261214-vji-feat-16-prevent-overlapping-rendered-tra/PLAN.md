---
feature: Feat-16-fix-overlapping-trailer-captions
date: 2026-12-14
status: in-progress
---

# Feat-16 — Prevent overlapping rendered trailer captions

## Scope

Groq word timings can extend a rendered subtitle card into the next card's start. Since all cards use the same fixed subtitle position, the video can display two phrases on top of each other. Constrain rendered ASS dialogue intervals to a chronological, non-overlapping schedule with a one-frame gap at the configured frame rate. Preserve transcript text, source timing data, karaoke fill, and the visual profile.

## Verification

- Extend `verify:trailer-render-profile` with synthetic overlapping phrase and wrapped-card timing cases; confirm no Dialogue intervals overlap after centisecond rounding.
- Run `npm run typecheck`, `npm run build`, and `npm run verify:trailer-render-profile`.
- Render and inspect the episode 355 / DC339 evaluation trailer locally; verify MP4 dimensions, aspect ratio, audio, and decode.
- Deliver via the existing Admin API CI/CD release workflow.

No production episode rows or media are modified during local evaluation.
