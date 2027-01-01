# Feat-38 API implementation summary

- Added the `episode-video` artifact selector and stable `episode-video.mp4` archive entry.
- The artifact service reads the saved filename from the episode repository, applies `basename`, and resolves it under the episode media directory. `lstat` rejects directories and symbolic links; the existing source-evidence lifecycle invalidates changed source bytes.
- Updated the route Zod schema, OpenAPI selector lists, and trailer artifact verifier's contract assertion.
- Extended the artifact verifier for successful inclusion, missing saved metadata, directory/symlink rejection, default-all behavior, and source replacement invalidation.

## Verification

- `npm run build` — passed.
- `npm run verify:episode-artifact-downloads` — passed.
- `npm run verify:trailer-video-artifact` — passed.

## Release

Pending review, merge, and API pipeline deployment. Deploy API before Admin UI.
