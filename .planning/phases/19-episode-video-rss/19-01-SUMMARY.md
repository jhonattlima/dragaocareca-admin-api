---
phase: 19-episode-video-rss
plan: 01
feature: Feat-28-video-podcast-rss
status: implemented-awaiting-release
completed: 2026-12-19
---

# Phase 19 Summary — Episode video RSS

Implemented authenticated optional MP4 staging, owner-bound draft validation for new episodes, MP4 signature checks, bounded disk streaming, Save-time promotion to unique canonical names, nullable filename/byte persistence, previous-file preservation on failed replacement, pending-stage discard, and backup on episode deletion. Feed generation retains the MP3 primary enclosure and adds a namespaced Podcasting 2.0 alternate enclosure only for an existing canonical MP4, including snapshot-backed legacy items. OpenAPI and the API README describe the new API and `EPISODE_VIDEO_MAX_BYTES` setting (2 GiB default).

`npm run build` passed. No test suite was run. A read-only VPS check on 2026-12-19 reported 11G free on `/`; recheck immediately before release. A max-size replacement can temporarily use about 6 GiB.
