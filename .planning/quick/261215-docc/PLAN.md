---
feature: Feat-25-document-caption-capacity-and-retention-boundaries
date: 2026-12-15
status: complete
---

# Feat-25 — Record API caption capacity and candidate lifecycle boundaries

## Scope

- Repository: `dragaocareca-admin-api`; documentation only.
- Record current maximum trailer duration found in production media and link the coverage to Feat-24's exact-image VPS render.
- Clarify the implemented post-Save cleanup versus unset age-based cleanup for abandoned candidates.
- Keep the unsafe-mode and human-reference/capacity gates explicit; invent no thresholds and change no runtime or environment settings.

## Evidence

- Read-only VPS inventory: 319 trailer MP3s. Longest is API episode 336, 84.924082 seconds; next are episode 125, 75.833469 seconds, and episode 361, 62.511020 seconds.
- Feat-24 successfully rendered DC336 serially on the promoted image at the production resource limits. This is a single observation, not peak/concurrency capacity proof and not evidence for future longer uploads.
- `cleanupUnusedTrailerCandidatesAfterEpisodeSave` preserves the committed candidate matching the canonical trailer hash and queues other episode candidates through guarded, retryable cleanup. Age cleanup is independently inactive when `TRAILER_CANDIDATE_RETENTION_DAYS` is unset.

## Verification

Documentation checked against deployed VPS inventory, Feat-24 evidence, API cleanup implementation, and the owner-approved Save behavior. No code tests, deploy, or production mutations were performed.
