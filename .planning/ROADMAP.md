# Roadmap: dragaocareca-admin-api

## Overview

This roadmap tracks active and future milestone planning. Completed milestones and their phase artifacts are archived under `.planning/milestones/`.

## Milestones

- ✅ **v1.0 Backend platform foundation** — Phases 1-4, shipped 2026-06-27. [Archive](./milestones/v1.0-ROADMAP.md)
- ✅ **v1.1 Public frontend API responses** — Phases 5-8, shipped 2026-07-23. [Archive](./milestones/v1.1-ROADMAP.md)
- ✅ **v1.2 Episode AI authoring API** — Phases 9-11, shipped 2026-07-23. [Archive](./milestones/v1.2-ROADMAP.md)
- ✅ **v1.3 Episode Artifact Downloads** — Phases 12-14, shipped 2026-07-31. [Archive](./milestones/v1.3-ROADMAP.md)
- ✅ **v1.4 Trailer Video Publishing** — Phases 15-18, shipped 2026-08-21. [Archive](./milestones/v1.4-ROADMAP.md)

## Active milestone — v1.5 Episode Video in RSS (Feat-28)

**Goal:** Accept an optional full-episode MP4, stage it until episode Save, and publish it as a Podcasting 2.0 alternate enclosure while keeping the current MP3 enclosure unchanged.

| Phase | Goal | Requirements | Central phase |
|---:|---|---|---:|
| 19 | Add episode video upload/staging, safe Save promotion, persistence, and RSS alternate enclosure | VID-API-01–05, VID-FEED-01–03 | Ecosystem Phase 35 |

**Constraints:** Keep episode video separate from trailer media; use configurable upload size selected after VPS disk preflight; preserve old video on failed replacement; preserve XML snapshot GUID/description; make no Spotify or universal MP4 playback promise.

## Archive Index

- [MILESTONES.md](./MILESTONES.md) is the canonical completed-milestone index.
- [Pre-GSD feature history](./milestones/PRE-GSD-HISTORY.md) preserves completed work that predates retained GSD phase artifacts.

## Archive Index

- [MILESTONES.md](./MILESTONES.md) is the canonical completed-milestone index.
- [Pre-GSD feature history](./milestones/PRE-GSD-HISTORY.md) preserves completed work that predates retained GSD phase artifacts.

---
*Last updated: 2026-08-21 after v1.4 milestone completion*
