---
feature: Feat-18-shift-karaoke-fill-150ms
date: 2026-12-15
status: deployed
---

# Feat-18 — Shift red karaoke fill without moving white captions

## Implementation

- Bumped the square karaoke render profile to revision 5.
- Emit a static white caption layer at the original Groq intervals and a separate transparent red karaoke layer.
- Start the red layer 150 ms early, keep it invisible until the original caption onset, and leave it visible through the caption's original end. Clamp lead at media time zero and for very short caption cards.
- Start each wrapped card's karaoke schedule at that card's first word rather than carrying a gap from the prior card.
- Prevent visible caption overlap independently in the static and karaoke layers.

## Validation sample

- Windows path: `E:\Jhonatt\Downloads\Feat-18-DC357-Karaoke-Fill-2026-12-15\DC357-45s-fill-150ms-early.mp4`
- SHA-256 `6ba1b9212701c1f6fe6e320779cc04789c4ac3ee207c569b22c2f16dc5414226`; 7,553,598 bytes; 45.000 seconds.
- H.264 Main / AAC-LC, 1280×1280, yuv420p, SAR 1:1; complete decode passed.
- Exact production FFmpeg image: `ghcr.io/jhonattlima/dragaocareca-admin-api@sha256:e1c95603bc826c98f8e9bdb801fc78d659644ad60ecde78037db426def6a6407`.
- `npm run build` and focused `verify-trailer-render-profile` passed. The generated ASS was compared to the previous sample: all 20 static caption intervals and wrapped text matched; fill lead was 150 ms except the media-start clamp.

The owner approved the preview on 2026-12-15. Admin API PR [#23](https://github.com/jhonattlima/dragaocareca-admin-api/pull/23) merged as `9450b7584c766fdb1d4fdb0ee0e74b390a2e819e`; release workflow [run #20](https://github.com/jhonattlima/dragaocareca-admin-api/actions/runs/49559740128) passed contract tests, immutable image publication, VPS candidate deployment, smoke test, and blue/green promotion. No episode was uploaded or published externally during validation.
