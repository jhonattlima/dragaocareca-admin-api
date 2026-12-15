---
feature: Feat-18-shift-karaoke-fill-150ms
date: 2026-12-15
status: in-progress
---

# Feat-18 — Advance red karaoke fill while keeping caption display fixed

## Scope

Change only the trailer ASS rendering profile. Render each caption as a white static base event at the existing Groq caption interval plus a transparent karaoke layer whose red fill timeline leads by 150 ms. Keep the fixed 75 pt font, y=1143 anchor, wrapping, source transcript, and audio unchanged. Clamp the lead at the media start and for very short cards; prevent overlap independently on both ASS layers. Increment the profile revision.

## Boundary and release

- Owner: Admin API `trailer-render-profile.service.ts`.
- Consumers: existing trailer candidate renderer; its HTTP/UI contract does not change.
- No database migration, config/environment change, production write, or deploy in this package.
- Feature branch: `Feat-18-shift-karaoke-fill-150ms` from latest `origin/main`.

## Verification

- Build the API and run `verify:trailer-render-profile` for the renderer contract.
- Render the full DC357 sample using the immutable production image for FFmpeg and the copied Groq timings.
- Confirm H.264/AAC 1280x1280, full decode, no within-layer ASS overlaps, static layer remains on original times, and the red layer's onset is 150 ms earlier where possible.
- Provide the result under the Windows Downloads path recorded in the ecosystem summary for owner review.
