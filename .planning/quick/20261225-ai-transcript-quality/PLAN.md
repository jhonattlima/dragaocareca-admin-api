---
feature: Feat-29-ai-transcript-quality
date: 2026-12-25
status: implementation
---

# Feat-29 — Faster transcription retries and more grounded AI output

Keep the existing Groq transcription provider and durable checkpoint lifecycle. If a Groq audio-seconds-per-hour rejection reports remaining quota, split only the rejected episode chunk into bounded subchunks and checkpoint successful parts; if quota is exhausted or the provider supplies no usable remaining-quota evidence, keep its retry deadline authoritative.

For Gemini summary and hashtag requests, retry once only when the provider returns HTTP 503 (temporary availability/capacity failure), honoring `Retry-After` up to a five-second cap and using a one-second default when the header is absent. Then preserve the existing Groq fallback. Do not retry HTTP 429 quota responses.

For episode transcription, persist the next Groq quota retry time in the transcript draft status, expose it additively through the existing status endpoint, and log per-chunk provider latency/result without transcript text. Keep sequential requests and current adaptive subchunk/checkpoint behavior until measured production latency demonstrates safe capacity for concurrency.

Verify partial-quota splitting end to end: only the rejected five-minute chunk is split, successful subparts are checkpointed, and a retry after the cooldown reuses completed parts without sending them to Groq again. Keep exhausted quota on the existing durable-deadline path.

Before summary drafting, extract short factual notes with literal transcript excerpts and verify each quote against the current transcript. Keep Gemini primary with the existing Groq fallback, and retain the public summary/status contract. Sample long transcript input across the whole episode. Generate up to 30 Instagram candidates in editorial priority order, each with a literal matching transcript excerpt. Remove the arbitrary numeric relevance score and boolean relevance flag. Keep YouTube approximate counts as separate metadata for at most three candidates; they do not reorder Instagram suggestions. Legacy persisted drafts with old score fields remain readable and ignore those values.

See the ecosystem package plan at `../../../../../.planning/quick/20261225-ai-transcript-quality/PLAN.md`.
