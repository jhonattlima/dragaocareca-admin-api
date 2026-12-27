---
feature: Feat-30-instagram-hashtag-curation
date: 2026-12-27
status: implementation-complete
---

# Summary

- New episode Save schema accepts at most five Instagram hashtags.
- Social caption rendering limits fresh metadata and legacy publication retries to five.
- The candidate pool remains up to 30; the OpenAPI snapshot explains that the first five are the default Instagram selection and that ordering is editorial, not reach/popularity.
- `npm run verify:episode-publication-contract` passed, including five/six Save validation and legacy 50-tag caption bounding.
- `npm run verify:episode-hashtag-authoring` passed.
- `npm run build` passed as part of both verifiers; no provider calls or production writes were performed.
