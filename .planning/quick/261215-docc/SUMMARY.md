---
feature: Feat-25-document-caption-capacity-and-retention-boundaries
date: 2026-12-15
status: complete
---

# Feat-25 — Caption capacity coverage and candidate lifecycle boundaries

The read-only VPS inventory covered 319 trailer MP3 files. DC336 is the longest current file at 84.924082 seconds and was already rendered successfully in Feat-24; episodes 125 and 361 follow at 75.833469 and 62.511020 seconds. This is current inventory evidence only; no upload duration limit was introduced.

The API report now distinguishes the user's implemented post-Save unused-candidate cleanup from optional age-based cleanup of abandoned candidates. Age cleanup stays disabled while unset. Recertification still requires a Groq-specific human-reviewed calibration bundle and broader capacity evidence; one serial VPS render does not close those gates. Production configuration remains unchanged and `TRAILER_CAPTION_UNSAFE_TEST_MODE=true` remains enabled.

Documentation only; no tests, deployment, or production mutations were performed.
