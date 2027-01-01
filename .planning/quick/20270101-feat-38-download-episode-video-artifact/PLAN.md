# Feat-38 — Download full-episode video artifact (API)

## Goal and boundary

Extend the existing authenticated artifact-job catalog to include a saved full-episode MP4. The API owns selector validation, source resolution, snapshot/evidence, ZIP entry naming, and OpenAPI documentation. No client path is accepted.

## Acceptance and verification

- `episode-video` resolves from `episodeVideoFileName` in the saved episode row and is constrained to the episode's canonical final media directory.
- The ZIP entry is always `episode-{id}/episode-video.mp4`.
- Missing metadata, directories, symlinks, and source mutation are rejected/invalidated safely.
- Default-all and request schemas include the selector.
- Run `npm run build`, `npm run verify:episode-artifact-downloads`, and `npm run verify:trailer-video-artifact`.

## Consumer and release order

Admin UI consumes the selector added in the same Feat-38 package. API must merge and deploy before UI.
