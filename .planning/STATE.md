---
gsd_state_version: "1.0"
milestone: v1.5
status: Phase 35 implemented; Phase 36 release gate pending
stopped_at: Phase 19 code/build complete; PR and production release remain pending
last_updated: "2026-12-19T13:20:00Z"
last_activity: 2026-12-19
last_activity_desc: Implemented optional MP4 staging, Save-time promotion, and RSS alternate enclosure; API build passed
state_head: a4a5534bc0e0068681fadf124775681bbb667c79
milestone_name: Episode Video in RSS
current_phase: 19
current_phase_name: Episode video upload and RSS alternate enclosure
current_plan: 1
progress:
  total_phases: 1
  completed_phases: 1
  total_plans: 1
  completed_plans: 1
---

# Project State

## Project Reference

See: .planning/PROJECT.md (updated 2026-08-21)

**Core value:** Serve the public frontend with stable backend-owned data contracts so page rendering no longer depends on legacy PHP responses or client-side reconstruction rules.
**Current focus:** Feat-28 Phase 19 implements optional full-episode video staging, save-time promotion, and a Podcasting 2.0 alternate enclosure. The existing MP3 remains primary; compatibility research distinguishes tag declarations from direct MP4/HLS playback.

## Current Position

Phase: 19 — Episode video upload and RSS alternate enclosure
Plan: 19-01 implemented
Status: Code and non-test build complete; PR/release preparation pending
Last activity: 2026-12-19 — optional full-episode MP4, safe Save promotion, and feed serialization implemented

## Active Quick Package

Feat-36 (`Feat-36-cloudflare-episode-transcription`) is merged and deployed; release run `53197028084` passed CI and blue/green health checks. Feat-37 (`Feat-37-secure-cloudflare-runtime-credentials`) wires GitHub `production` environment secrets into the private API runtime env so Cloudflare can become active without manual VPS access. Groq remains fallback and the calibrated timed-trailer caption path remains on Groq. Production activation is pending the owner adding the two Cloudflare values to the GitHub production environment.

## Accumulated Context

### Decisions

Decisions are logged in PROJECT.md Key Decisions table.
Recent decisions affecting current work:

- [Milestone v1.1]: Replace legacy PHP public responses with backend-owned JSON endpoints.
- [Milestone v1.1]: Keep public data split across distinct endpoints.
- [Milestone v1.1]: Rename public support terminology from `patreon` to `supporters`.
- [Milestone v1.2]: Keep summary generation transcript-only and sequential.
- [Milestone v1.2]: Store suggested summaries as draft artifacts beside the episode files.
- [Milestone v1.2]: Expose summary drafts through a protected backend read endpoint.
- [Post-v1.2]: Use Gemini as the current configured provider for transcript and summary generation; preserve internal/llama fallbacks.
- [Post-v1.2]: Use production-feed structure as a static summary style reference, never as factual generation context.
- [Phase ?]: Plan 12-02 may install archiver; @types/archiver remains conditional on TypeScript compiler evidence.
- [Phase ?]: Install only approved archiver; defer @types/archiver until a future import produces a compiler declaration error.
- [Phase ?]: Run artifact-download verification as a compiled development script before selector or preflight implementation.
- [Phase ?]: Use lstat so only regular canonical final files can enter artifact preflight; symlinks and directories are treated as missing.
- [Phase ?]: Accept duplicate selector values only within one valid CSV and normalize them into the fixed catalog order; reject repeated query keys.
- [Phase ?]: Use Archiver v8 ZipArchive at runtime and install @types/archiver only after compiler evidence.
- [Phase ?]: Persist selector names, generated basenames, and SHA-256-or-missing evidence only; never persist source paths.
- [Phase ?]: Revalidate the complete evidence map before ready reuse, status exposure, and archive streaming.
- [Phase ?]: Publish ZIP output only after same-directory temporary output closes and renames successfully.
- [Phase ?]: Run interrupted-job recovery only during worker startup so normal prepare/status traffic cannot requeue live work.
- [Phase ?]: Retire the legacy direct ZIP stream behind authenticated 410 JSON that names the prepare endpoint.
- [Phase ?]: Document only public preparation status fields; cache and filesystem internals remain server-only.
- [Phase ?]: Apply Cache-Control: no-store before lifecycle authentication so error JSON cannot be cached.
- [Phase ?]: Coalesce normalized artifact preparation lookup, ready revalidation, and persistence per cache key to prevent duplicate FIFO jobs.
- [Phase ?]: Prefer queued or preparing cache-key manifests before valid revalidated ready candidates so stale history never shadows active work.
- [Phase ?]: Use an anchored OpenAPI pattern for fixed nonempty selector CSV grammar and prove it against parser and route behavior.
- [Phase ?]: Require a non-zero source-byte progress sample or a strictly increasing preparing pair before accepting live assembly evidence.
- [Phase ?]: Invoke the exported worker startup path offline and always call its returned stop callback in finally.
- [Phase ?]: Preserve the current artifact jobs routes; default-all is an omitted JSON body or artifacts property, not a CSV route.
- [Phase ?]: Keep final trailer-video metadata distinct from the existing audio trailer and reserve manual-sync-required for replacements.
- [Phase ?]: Keep initial final trailer-video uploads unpublished; mark later or previously published replacements manual-sync-required.
- [Phase ?]: Promote trailer video through a final-directory temporary file and rollback copy so metadata persistence failures preserve the previous canonical artifact.
- [Phase ?]: Keep trailer-video separate from the existing audio trailer selector and fixed ZIP filename.
- [Phase ?]: Use existing canonical-final lstat and source-evidence revalidation for trailer-video artifacts.
- [Phase ?]: Use in-memory multipart streams against the direct protected route stack for offline trailer-video verification.
- [Phase ?]: Keep final-video OpenAPI and closed selector documentation under compiled verifier assertions.
- [Milestone v1.4]: New Episode uploads require an owner-bound, expiring draft reservation and stage before the matching Save promotes them to final media.
- [Milestone v1.4]: YouTube upload is a durable, API-owned private-first job; explicit public publication, title/hashtag metadata, and retention are separate concerns.
- [Phase ?]: Consume a draft only after all durable create, media, metadata, and post-create steps succeed.
- [Phase ?]: Use a conditional repository transition to bind consumption to the exact owner, episode, active state, and expiry.
- [Phase ?]: Keep the lifecycle foundation entirely local: it reads only NODE_ENV and uses no OAuth configuration or network client.
- [Phase ?]: Expose deterministic repository and worker focus branches now so later plans extend real contracts instead of deferring coverage.
- [Phase ?]: Coalesce only active jobs for the exact canonical filename, SHA-256, and byte count; source replacement obsoletes earlier active rows.
- [Phase ?]: Every worker-owned mutation includes the job source, expected revision, and lease ID in its SQL predicate.
- [Phase ?]: Repository verification initializes a temporary SQLite fixture before importing persistence, avoiding the configured application database.
- [Phase ?]: Keep private resumable sessions, provider IDs, OAuth tokens, and raw responses inside internal provider/service types.
- [Phase ?]: A local cancellation after any accepted bytes or provider video reports provider-video-retained, never a claimed remote rollback.
- [Phase ?]: Only enable the live worker with YOUTUBE_TRAILER_JOB_ENABLED=true after the Plan 16-06 human OAuth/channel checkpoint.
- [Phase ?]: Expose private trailer jobs through a safe DTO allowlist; provider/session/source internals remain service-only.
- [Phase ?]: Phase 18 Plan 01 uses fixed non-borrowable 90 automatic / 10 manual YouTube search reservations and one lookup lane.
- [Phase ?]: Phase 18 Plan 01 persists normalized suggestedTags inside the shared episode state with the root version retained for stale-write protection.
- [Phase ?]: Phase 18 Plan 02 uses a normalized SQLite count cache and atomic non-borrowable Pacific-day 90 automatic / 10 manual YouTube search admission.
- [Phase ?]: Phase 18 Plan 02 keeps provider errors retryable, serializes lookup misses, and validates exactly 50 structured Gemini candidates before relevance-gated ranking.
- [Phase ?]: Queue hashtag authoring only after durable summary completion and guard writes with root version plus saved-summary SHA-256 digest.
- [Phase ?]: Expose persisted advisory suggestions and manual approximate-count lookup through protected no-store contracts.
- [Phase ?]: Keep Phase 18 proof offline with injected fake Gemini/OAuth/search seams and a fetch live-boundary tripwire.
- [Phase ?]: Verify protected route DTOs against actual in-memory Express output and the emitted OpenAPI subset.
- [Phase ?]: Keep the Phase 17 verifier fully offline with injected fake-provider behavior and a global fetch/OAuth tripwire.
- [Phase ?]: Use unique temporary SQLite/media/staging roots for the new harness; existing regression verifiers remain standalone commands.
- [Phase ?]: Use additive job-row publication state with exact source fingerprint, revision, and publication lease CAS guards.
- [Phase ?]: Keep YouTube publication methods internal with fixed server-side channel/playlist authority and normalized provider records.
- [Phase ?]: Private-first publication persists the exact saved summary and only exposes the canonical URL after playlist and public confirmation.
- [Phase ?]: Retention keeps the current trailer plus the newest 12 eligible versions and restores files on cleanup failure without public rollback.
- [Phase ?]: Keep trailer publication explicitly disabled by default after read-only OAuth/channel readiness approval; enabling remains a separate deployment choice.
- [Phase ?]: Verify the compiled protected Express route in memory with no-store-before-auth, strict DTO, delegation, and OpenAPI parity assertions; no local listener or live network is required.
- [Phase ?]: Keep live OAuth, YouTube writes, and VPS access outside the automated validation gate.
- [Phase ?]: Update stale Phase 16 verifier boundaries to accept and assert the Phase 17 publication route while preserving draft and private-job safety checks.
- [Phase ?]: Keep Phase 17 provider and retention failure evidence inside the existing offline verifier with no live YouTube or OAuth writes.
- [Phase ?]: Enforce a maximum of three hashtags at the publication service boundary and reject invalid metadata before provider delegation.
- [Phase 18]: Use Gemini as the primary summary and hashtag-authoring provider, with Groq as the automatic fallback; persist and expose the actual provider used for each step.
- [Phase 18]: Keep hashtag authoring advisory: a failed or invalid provider response must not invalidate a completed summary, and its retry/error state stays in `suggestedTags`.
- [Phase 18]: Keep provider status in the existing episode state and protected DTOs rather than creating parallel status files or UI-trigger endpoints.
- [Post-v1.4]: Preserve title/summary/hashtags in the publication job snapshot while hashing only provider metadata; a save of an already-public trailer reconciles YouTube title/description so missing hashtags can be corrected without re-uploading.
- [Operational]: Production Meta publication uses one `META_SYSTEM_USER_ACCESS_TOKEN`; validate that Meta reports token type `SYSTEM_USER`, not a short-lived `USER` token. The protected Meta status endpoint intentionally blocks publication when the token expires within seven days.
- [Operational]: Episode save refreshes social metadata only while an effect is undelivered. A historical published `[Draft ...]` social post is a manual recovery: retire the exact remote post before requeueing, then verify the replacement remote ID and final caption to avoid duplicates.

### Pending Todos

- Run a live provider smoke test after deployment/restart and observe Gemini quota, Groq fallback quality, and YouTube lookup quota. Offline verification is the release gate.
- The DC 347 Facebook post was replaced with its final metadata. The legacy Instagram Reel remains operator-manual recovery because the validated system-user token can publish but Meta rejected deletion with Graph error `(#10)`; after manual deletion, perform one controlled requeue/republication.

### Blockers/Concerns

- Milestone v1.1 was archived as an override closeout because Phases 6-8 did not retain their original GSD phase directories and summaries.
- Phase 5 runtime validation is now captured through `npm run verify:public-episodes`, which verifies the shipped route handler without relying on sandboxed localhost networking.

### Quick Tasks Completed

| # | Description | Date | Commit | Directory |
|---|-------------|------|--------|-----------|
| 261003-4no | Prevent Instagram hashtag overflow on new and retried publication effects | 2026-10-03 | 305cc3e | [261003-4no](./quick/261003-4no-prevent-instagram-hashtag-overflow-on-ne/) |
| 20261227-feat-30 | Curate Instagram hashtags from up to 30 candidates; enforce five selected tags at Save and delivery | 2026-12-27 | PR #38 open | [Feat-30](./quick/20261227-feat-30-instagram-hashtag-curation/) |
| 261009-fq7 | Corrigir publicação social antecipada e metadados Draft em episódios agendados | 2026-10-09 | a9f9bc0 | [261009-fq7](../../../.planning/quick/261009-fq7-corrigir-publica-o-antecipada-de-faceboo/) |
| 261009-lr9 | Corrigir recuperação de container Instagram ainda em processamento | 2026-10-09 | a9b811e | [261009-lr9](../../../.planning/quick/261009-lr9-corrigir-entrega-ausente-do-instagram-ap/) |
| 4 | corrigir renderização de convidados estruturados no feed RSS | 2026-10-16 | 56bf472 | — |
| 5 | Normalizar destaques excedentes na geração de summary | 2026-11-06 | 121e4c2 | — |
| 261214-ukl | Feat-15: normalize trailer participant names and sentence casing | 2026-12-14 | c9d6aed | [261214-ukl-feat-15-trailer-transcript-name-and-casing](./quick/261214-ukl-feat-15-trailer-transcript-name-and-casing/) |
| 261214-vji | Feat-16: prevent overlapping rendered trailer captions | 2026-12-14 | `c99a312` (PR #20); production run `49442690717` | [261214-vji-feat-16-prevent-overlapping-rendered-tra](./quick/261214-vji-feat-16-prevent-overlapping-rendered-tra/) |
| 261215-vdr | Feat-17: refresh Groq caption review samples against the current production image | 2026-12-15 | Documentation/evidence only; both current-image samples owner-approved; broader capacity/retention gates remain | [Evidence](./quick/261215-vdr-feat-17-refresh-caption-review-samples/SUMMARY.md) |
| 261215-j8m | Feat-19: test concurrent timed-caption renders and generate a short current-image sample | 2026-12-15 | DC362 short sample approved; local concurrent renders completed with memory saturation and swap, so VPS headroom remains unproven | [Evidence](./quick/261215-j8m-test-caption-concurrency-and-short-sample/SUMMARY.md) |
| 261215-lgv | Feat-20: clean up unused trailer candidate files after successful episode Save | 2026-12-15 | API PR #26 merged as `f72ceba`; release run `49620655990` passed after retry | [Evidence](./quick/261215-lgv-feat-20-cleanup-unused-trailer-candidates-after-save/SUMMARY.md) |
| 261215-f21 | Feat-21: measure serial timed-caption render under VPS container limits | 2026-12-15 | DC336 serial render matched approved output but saturated the 768 MiB memory cap; no production state changed | [Evidence](./quick/261215-f21-measure-serial-caption-render-vps-limits/SUMMARY.md) |
| 261215-f22 | Feat-22: compare disk-backed and tmpfs timed-caption render memory | 2026-12-15 | Disk-backed DC336 render matched approved output but again saturated the 768 MiB cap; tmpfs was not the cause; no production state changed | [Evidence](./quick/261215-f22-compare-disk-backed-caption-memory/SUMMARY.md) |
| 261215-nwd | Feat-23: profile and reduce FFmpeg timed-caption render memory | 2026-12-15 | 1d4a4c3 | [261215-nwd-profile-and-reduce-ffmpeg-caption-memory](./quick/261215-nwd-profile-and-reduce-ffmpeg-caption-memory/) |
| 261215-vpsc | Feat-24: validate deployed timed-caption render under real VPS host conditions | 2026-12-15 | a0dff45 | [261215-vpsc-validate-caption-render-on-vps](./quick/261215-vpsc-validate-caption-render-on-vps/) |
| 261215-docc | Feat-25: record API caption capacity coverage and candidate lifecycle boundaries | 2026-12-15 | PR #31 → `14ee03a` | [261215-docc](./quick/261215-docc/) |
| 261215-feat-26 | Feat-26: record owner review of current Groq caption samples | 2026-12-15 | Documentation only; no runtime or production changes | [261215-feat-26-record-caption-sample-review](./quick/261215-feat-26-record-caption-sample-review/) |

### Roadmap Evolution

- Phase 13 edited: formalized ZIP preparation goal, success criteria, and ZIP-01 through ZIP-07 requirements
- Phase 14 added: reconcile the artifact-job API contract and harden its ZIP lifecycle after the v1.3 audit found documentation and verification drift.

## Deferred Items

| Category | Item | Status | Deferred At |
|----------|------|--------|-------------|
| artifact | Missing original GSD phase directories/summaries for Phases 6-8 | acknowledged at milestone closeout | 2026-07-23 |
| verification | Milestone closeout used reconciled code/docs evidence for Phases 6-8 rather than preserved phase-level verification artifacts | acknowledged at milestone closeout | 2026-07-23 |
| feature | admin-web summary-field prefill | deferred to later frontend milestone | 2026-07-23 |
| technology | local ASR removal with remote transcription | completed locally; production rollout tracked in Feat-36 | 2026-10-04 |

### TD-001: Deploy remote-only transcription

Superseded by Feat-36: full-episode speech-to-text uses Cloudflare Workers AI first and falls back to Groq; timed-trailer speech-to-text remains on Groq. If both full-episode providers fail, the transcript remains available for manual correction. Local ASR is not used. Timed trailer karaoke now requests Groq word timestamps and preserves them privately across transcript edits; if a candidate lacks word timing, the worker attempts one Groq timing pass and still falls back safely to waveform-only output if unavailable. WhisperX/Wav2Vec calibration and alignment code is retired. Production has the Groq preview-review evidence bundle installed at `/var/lib/dragaocareca/trailer-caption-evidence.json`, pinned to the exact active image digest; `TRAILER_CAPTION_UNSAFE_TEST_MODE=false`. The owner-approved review is visual/synchronization only, not lexical ground truth. Current serial capacity is certified through 84.924082 seconds; longer/unmeasured trailers fall back to waveform-only. Keep renders serial. The owner's requested post-Save cleanup of unused private candidates is implemented. `TRAILER_CANDIDATE_RETENTION_DAYS` remains unset; age-based cleanup is separate and optional for abandoned candidates.

## Session Continuity

Last session: 2026-12-16
Stopped at: Feat-27 production caption evidence activation and health verification
Resume file: .planning/quick/261215-feat-27-preview-first-caption-certification/SUMMARY.md

## Performance Metrics

| Plan | Duration | Tasks | Files |
|------|----------|-------|-------|
| Phase 12 P01 | 0 | 1 tasks | 1 files |
| Phase 12 P02 | 3min | 2 tasks | 3 files |
| Phase 12 P03 | 1min | 2 tasks | 2 files |
| Phase 12 P04 | 8min | 2 tasks | 5 files |
| Phase 13-return-zip-progress-to-user P01 | 24min | 2 tasks | 2 files |
| Phase 13-return-zip-progress-to-user P02 | 4min | 2 tasks | 5 files |
| Phase 13-return-zip-progress-to-user P03 | 5min | 2 tasks | 3 files |
| Phase 13-return-zip-progress-to-user P04 | 2min | 2 tasks | 2 files |
| Phase 13-return-zip-progress-to-user P05 | 4min | 2 tasks | 2 files |
| Phase 13-return-zip-progress-to-user P06 | 5min | 2 tasks | 1 files |
| Phase 14 P01 | 25min | 2 tasks | 9 files |
| Phase 15-final-trailer-video-artifact P01 | 10min | 2 tasks | 6 files |
| Phase 15-final-trailer-video-artifact P02 | 18min | 2 tasks | 5 files |
| Phase 15-final-trailer-video-artifact P03 | 12min | 2 tasks | 4 files |
| Phase 15 P04 | 34min | 2 tasks | 5 files |
| Phase 16-draft-staging-and-private-youtube-job P01 | 4min | 2 tasks | 5 files |
| Phase 16 P05 | 3min | 2 tasks | 2 files |
| Phase 16 P02 | 8min | 2 tasks | 3 files |
| Phase 16 P03 | 11min | 2 tasks | 9 files |
| Phase 16 P04 | 5min | 2 tasks | 6 files |
| Phase 18 P01 | 12min | 2 tasks | 5 files |
| Phase 18-episode-hashtag-authoring P02 | 12min | 3 tasks | 5 files |
| Phase 18-episode-hashtag-authoring P03 | 18min | 3 tasks | 6 files |
| Phase 18 P04 | 31min | 2 tasks | 2 files |
| Phase 17-trailer-metadata-publication-and-retention P00 | ~15 minutes | 2 tasks | 2 files |
| Phase 17 P01 | 12 | 2 tasks | 5 files |
| Phase 17 P02 | 12min | 2 tasks | 3 files |
| Phase 17 P3 | 10 | 2 tasks | 5 files |
| Phase 17 P04 | ~15 minutes | 2 tasks | 3 files |
| Phase 17 P5 | 35min | 2 tasks | 4 files |

## Operator Next Steps

- Start the next milestone with `$gsd-new-milestone`

## Guild foundation — 2026-11-24

Creation-only Guild migration and eight read endpoints implemented locally; see [implementation record](implementation/GUILD-FOUNDATION.md) and [contracts/operations](../docs/features/guild-foundation.md). Games, achievements and XP progression are separate modules; achievement scope distinguishes Guild-wide/game-specific badges. Verified with `npm run typecheck` and `npm run verify:guild-foundation` against disposable fixtures. No production migration, import, member auth, gameplay/reward mutation, provider calls or deployment performed. Existing milestone history above is retained; this foundation does not mark full Guild migration complete.

Production update 2026-11-24: foundation deployed at `ad8a7f9`, schema applied after rehearsal and backup. All 29 previous tables/16,234 rows confirmed unchanged; new business tables empty; API healthy and public/admin boundary checked. Initial member auth, gameplay/rewards and legacy data import remain pending. See `docs/features/guild-foundation.md` for rollout/recovery evidence.

Guild v0.9 cross-repository work is tracked centrally; see [GUILD-V09.md](GUILD-V09.md) for this backend's current ownership and verification. Do not confuse the completed podcast milestone above with the full Guild migration.


### Feat-28 release notes

- API accepts an optional MP4 in private staging, promotes only during Save, retains prior media on failed replacement, and appends Podcasting 2.0 alternate enclosure for existing canonical media.
- Admin UI adds file selection/drop, progress, pending/saved previews, size and filename states, and reset cleanup.
- API `npm run build` and UI `npm run build` passed; UI emits existing budget warnings. No test suites were run.
- Read-only VPS preflight (2026-12-19): 11G available on root filesystem. Recheck before deployment; code default upload limit is 2 GiB.
- Manual end-to-end desktop verification remains blocked until API is merged/deployed.
