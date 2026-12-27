---
feature: Feat-30-instagram-hashtag-curation
date: 2026-12-27
status: implementation
---

# Feat-30 — API hashtag contract

## Goal

Keep the Gemini candidate pool at up to 30, but enforce five selected hashtags at episode Save and provider-send time.

## Tasks

1. Keep candidate generation and editorial ordering unchanged; document that the first five are the default Instagram selection.
2. Set the episode `instagramHashtags` schema limit to five.
3. Set the social caption hashtag limit to five so persisted legacy publication effects cannot retry with more than five.
4. Update offline contract verification and OpenAPI descriptions to distinguish 30 candidates from five selected/published tags.
5. Run typecheck, build, and focused publication/authoring contract verifiers.

## Compatibility

Existing publication rows remain readable; runtime rendering bounds their outgoing caption. New Save requests with more than five selected Instagram hashtags are rejected.
