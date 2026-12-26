---
feature: Feat-29-ai-transcript-quality
date: 2026-12-25
status: implementation
---

# Feat-29 — Faster transcription retries and more grounded AI output

Keep the existing Groq transcription provider and durable checkpoint lifecycle. If a Groq audio-seconds-per-hour rejection reports remaining quota, split only the rejected episode chunk into bounded subchunks and checkpoint successful parts; if quota is exhausted or the provider supplies no usable remaining-quota evidence, keep its retry deadline authoritative.

Before summary drafting, extract short factual notes with literal transcript excerpts and verify each quote against the current transcript. Keep Gemini primary with the existing Groq fallback, and retain the public summary/status contract. Sample long transcript input across the whole episode. Generate up to 30 Instagram candidates in editorial priority order, each with a literal matching transcript excerpt. Remove the arbitrary numeric relevance score and boolean relevance flag. Keep YouTube approximate counts as separate metadata for at most three candidates; they do not reorder Instagram suggestions. Legacy persisted drafts with old score fields remain readable and ignore those values.

See the ecosystem package plan at `../../../../../.planning/quick/20261225-ai-transcript-quality/PLAN.md`.
