# dragaocareca-admin-api

## What This Is

An admin and public API service for Dragao Careca. It manages podcast episodes, media, feed generation, notifications, supporting backend workflows, and backend-owned public JSON contracts for the live/public frontend.

## Current State

- Latest shipped milestone: **v1.4 Trailer Video Publishing** on 2026-08-21
- Current milestone: **v1.5 Episode Video in RSS** — Feat-28 API phase 19 implemented; release pending review and deployment
- Save Episode writes embedded MP3 metadata and the uploaded JPEG front cover, using `EPISODE_AUDIO_ALBUM` (Season 4), the release date and sorted participants/guests; encoded audio and speech checkpoints survive tag-only edits.
- Episode and trailer transcript jobs use the configured remote-provider flow; episode transcription persists content-bound checkpoints and resumes after quota waits/restarts. Timed trailer karaoke uses Groq word timestamps, with a private audio-bound sidecar retained across transcript edits. WhisperX alignment has been removed.
- Current package: Feat-28 — add optional full-episode MP4 staging, save-time promotion, and Podcasting 2.0 RSS alternate enclosure. Preserve the primary MP3 enclosure and legacy snapshot fields. See root phase 35 for the cross-repository integration contract.

## Core Value

Serve the public frontend with stable backend-owned data contracts so page rendering no longer depends on legacy PHP responses or client-side reconstruction rules.

## Latest Milestone: v1.4 Trailer Video Publishing

**Goal:** Provide the backend-owned lifecycle for staging, privately transferring, explicitly publishing, and safely retaining trailer videos.

**Delivered:**
- Protected final trailer-video upload/replacement and artifact ZIP inclusion.
- Owner-bound draft staging and atomic promotion before New Episode save.
- Durable private-first YouTube jobs with recovery, retry, cancellation, and stale-source protection.
- Explicit publication, editable metadata, canonical URL persistence, and success-gated local retention.
- Transcript/summary-grounded hashtag authoring with cached approximate YouTube counts and protected manual lookup.

**Operational follow-up:** Live OAuth/channel enablement and external provider quota observation remain deployment tasks; frontend controls belong to `admin-web`.

## Previous Milestone: v1.3 Episode Artifact Downloads

**Goal:** Allow administrators to download the final media artifacts for one episode as a controlled ZIP archive.

**Target features:**
- Protected artifact-download endpoint with all-artifact and selected-artifact modes.
- English artifact selectors: `episode`, `trailer`, `transcript`, `image`, and `image-low`.
- ZIP response that reports partially missing requested artifacts without exposing internal paths.

## Requirements

### Validated

- Feed generation is backend-owned and already uses SQLite as the source of truth.
- Episode management, media storage, Telegram launch notifications, and transcription workflows are already implemented in this backend.
- The production public site behavior and the decommissioned `dragaocareca-site-v1` repo provide concrete references for the required public data shapes.
- Public episodes catalog and episode-detail endpoints are implemented under `/v1/public/episodes` and `/v1/public/episodes/:episodeId`.
- Public site endpoints are implemented under `/v1/public/about`, `/v1/public/contact`, `/v1/public/social`, `/v1/public/contacts`, and `/v1/public/site-config`.
- Public supporters data is implemented under `/v1/public/supporters` with `supporters` terminology and documented in the backend OpenAPI/feature docs.
- The backend can generate a suggested episode summary from transcript-only input.
- Summary generation stays sequential and lightweight enough for the 4 GB VPS target.
- Suggested summary drafts are persisted beside the episode files and kept separate from the final saved episode summary.
- Protected backend APIs expose the summary suggestion and generation state.
- Gemini summary output follows the production feed's editorial structure while using the current transcript as its only factual source.
- Phase 18 hashtag authoring generates transcript/summary-grounded candidates, uses bounded approximate YouTube relevance lookup, and persists suggestions inside the shared episode state.
- Summary and hashtag status contracts expose the provider actually used, including Gemini-to-Groq fallback, without exposing credentials or raw provider payloads.
- Phase 14 reconciles v1.3 around the authoritative protected artifact-job routes, including evidence-validated archive reuse and compiled verification.
- v1.4 is API-only: it owns local trailer storage, draft promotion, YouTube jobs, publication, and retention while retaining server-side media and feed ownership.
- v1.4 requirements TRAILER-01 through TRAILER-09 were validated and shipped.

### Active

- v1.5 Episode Video in RSS — API-owned upload, staging, nullable persistence, rollback-safe Save promotion, canonical media delivery, and Podcasting 2.0 `alternateEnclosure`. Requirements VID-API-01–05 and VID-FEED-01–03 are tracked centrally in the ecosystem repository.

### Out of Scope

- Moving feed generation or publication rules to the frontend — feed logic stays server-side.
- A single mega-endpoint for all public pages — the scope is distinct endpoints by concern.
- Public frontend redesign work — this milestone provides data contracts, not UI changes.
- Replacing the admin authentication model — auth bypass and admin auth behavior remain as-is.
- `dragaocareca-admin-ui` integration for pre-filling the summary field — defer to a later milestone in the frontend project.
- Local Whisper-family speech transcription and WhisperX caption alignment — removed in favor of remote speech-to-text and Groq word timestamps for timed karaoke.
- Staging, backup, and arbitrary-path downloads — v1.3 is limited to final episode artifacts.
- Angular controls remain in `dragaocareca-admin-ui`; this API milestone exposes contracts only. Automatic/scheduled publication, browser-side YouTube/OAuth calls, playlist curation, and deleting local videos before a successful public publish remain out of scope.

## Context

The backend already owns episode media layout, transcript generation, summary drafting, final media storage, authenticated uploads, YouTube OAuth configuration, and final-artifact ZIP preparation. v1.4 extends that workflow with a server-issued draft reservation, staging/promotion for New Episode uploads, durable private-first YouTube jobs, and explicit public publication without exposing provider credentials to the browser.

## Constraints

- **Architecture**: Keep feed generation server-side — the frontend must not own scheduling or feed assembly rules.
- **Source of truth**: SQLite episode data remains canonical for public episode responses.
- **Compatibility**: Use the production site and local, decommissioned `dragaocareca-site-v1` repo as behavioral references.
- **Scope**: Prefer minimal backend-focused changes that can be verified with `npm run typecheck` and `npm run build`.
- **Terminology**: Use `supporters` naming in public contracts instead of `patreon`.
- **Runtime**: The Hostinger VPS target has 4 GB RAM — AI work must run sequentially and stay lightweight.
- **Integration**: Reuse the existing transcript workflow rather than redesigning transcription in this milestone.
- **Security**: Artifact download must use a fixed allowlist and final media layout only — never accept filesystem paths from a request.
- **Publication**: YouTube transfer is private-first; only a separate authenticated publish action may make a ready video public. Successful public publication/update is required before retention can remove older local versions.
- **Metadata**: The API validates an editable 100-Unicode-character trailer title, uses the final saved summary, and returns approximate normalized-hashtag search counts with retrieval metadata.
- **Draft safety**: Browser-selected media may be staged only through a server-issued, owner-bound, expiring reservation. A failed, canceled, or abandoned upload must not replace a last-known-good final video.

## Key Decisions

| Decision | Rationale | Outcome |
|----------|-----------|---------|
| Replace legacy public PHP responses with backend-owned JSON endpoints | The backend already owns canonical content and media rules | ✓ Good |
| Keep public data split across distinct endpoints | Matches the requested scope and avoids one oversized contract | ✓ Good |
| Treat the live site and `dragaocareca-site-v1` repo as migration references | They define the real public data needs better than a greenfield spec | ✓ Good |
| Add a repo-native public-catalog verification script | Sandbox networking made localhost validation unreliable | ✓ Good |
| Use Gemini first with Groq fallback for transcription, and remove local speech-recognition runtimes | Preserve the existing remote-provider flow while avoiding local ASR runtimes on the constrained VPS | ✓ Good |
| Use Cloudflare Workers AI as the primary full-episode transcription provider with Groq fallback | The DC358 benchmark completed in about 3 minutes and returned timestamped segments; provider/model-bound chunk checkpoints preserve recovery while Groq retains fallback behavior | ✓ Adopted in Feat-36; production activation requires private Cloudflare runtime credentials |
| Keep timed trailer caption transcription on Groq when episode transcription moves to Cloudflare | The existing trailer caption evidence and synchronization calibration are tied to Groq word timestamps | ✓ Preserved in Feat-36 |
| Deliver production Cloudflare credentials through GitHub Actions `production` environment secrets | The owner does not access the VPS directly; keeping the production token in a GitHub environment secret lets the API pipeline update only its private runtime env file and preserves blue/green rollback | In progress in Feat-37 |
| Keep summary generation transcript-only and sequential | The 4 GB VPS target requires lightweight, backend-owned processing | ✓ Good |
| Store suggested summaries as draft artifacts beside the episode files | This preserves operator review/editability before save | ✓ Good |
| Expose summary drafts through a protected backend read endpoint | Future frontend integration can bind without rederiving workflow logic | ✓ Good |
| Keep transcription provider selection independent from summary and hashtag authoring | Each workflow can use its own remote provider; actual provider identity remains visible without exposing credentials | ✓ Good |
| Use the production RSS feed only as a static editorial-style reference | Preserve the established description shape without using other episodes as factual context | ✓ Good |
| Preserve `/v1/episodes/:episodeId/artifacts/jobs` as the artifact lifecycle contract | The v1.3 audit found the checked-out implementation, OpenAPI, and verifier already converge on jobs routes | ✓ Good |
| Keep trailer-video publishing backend-owned and manually triggered | It preserves the existing authenticated media workflow and avoids browser-side OAuth or scheduled publication rules | ✓ Good |
| Stage New Episode trailer uploads with owner-bound reservations | Immediate browser uploads must not let arbitrary episode IDs write media or expose a file as finalized before Save promotes it | ✓ Good |
| Use a private-first durable YouTube job before explicit public publishing | Upload completion and provider processing are not a public release; persisted jobs make polling, retry, cancellation, and stale-source protection backend concerns | ✓ Good |
| Retain local trailer-video versions only after confirmed public YouTube publication succeeds | A failed external publish must never cause the only local recovery copy to be removed | ✓ Good |
| After successful episode Save, retain only the candidate actually promoted as the canonical trailer and clean unused private candidate files through the durable cleanup queue | Candidate previews are disposable after Save; audit metadata remains durable, and worker/promotion leases must be respected | Feat-20 |

## Archived Milestones

<details>
<summary>v1.1 Public frontend API responses</summary>

Goal:
Replace the legacy public PHP data sources with distinct backend JSON endpoints that serve the home page and the other public frontend pages.

Target features:
- Public episodes catalog endpoint for the home page
- Public episode detail endpoint for `/episode/:id`
- Public people/contacts endpoint for author and credit rendering
- Public site metadata endpoint for shared social/email/support links
- Public supporters endpoint for the guilda/supporters page

</details>

<details>
<summary>v1.2 Episode AI authoring API</summary>

Goal:
Add backend-only summary suggestion support on top of the existing transcript workflow.

Target features:
- Summary suggestion generation from transcript-only input
- Sequential transcript-to-summary processing inside `admin-api`
- Suggested summary persisted in the episode folder for reuse/review before episode save
- Backend API surface only for this milestone; `admin-web` integration deferred

</details>

## Evolution

This document evolves at phase transitions and milestone boundaries.

**After each phase transition** (via `$gsd-transition`):
1. Requirements invalidated? → Move to Out of Scope with reason
2. Requirements validated? → Move to Validated with phase reference
3. New requirements emerged? → Add to Active
4. Decisions to log? → Add to Key Decisions
5. "What This Is" still accurate? → Update if drifted

**After each milestone** (via `$gsd-complete-milestone`):
1. Full review of all sections
2. Core Value check — still the right priority?
3. Audit Out of Scope — reasons still valid?
4. Update Context with current state

---
*Last updated: 2026-12-15 after Feat-20 implementation*
