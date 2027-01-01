---
feature: Feat-36-cloudflare-episode-transcription
status: in-progress
---

# Feat-36 — Cloudflare episode transcription

## Scope

Add Cloudflare Workers AI `@cf/openai/whisper-large-v3-turbo` as the primary full-episode transcript provider, retaining Groq as the failure fallback. Reuse five-minute WAV chunks and content-bound durable checkpointing. Leave timed trailer caption transcription and its Groq calibration untouched.

## Implementation

1. Extend server-only transcription config with Cloudflare account ID, API token, model ID, and provider selection; use Cloudflare as the default episode provider while keeping the trailer snapshot default explicitly Groq.
2. Implement the Cloudflare REST request and parse its `{result}` envelope, transcript text, segment timestamps, and optional word data; send WAV chunk bytes as base64 and avoid transcript/audio content in logs.
3. Bind checkpoint keys to the effective provider/model/language/chunk contract so cached Groq results cannot be mistaken for Cloudflare results.
4. On Cloudflare failure, update actual-provider status and restart via the existing Groq checkpoint/fallback path. Preserve Groq durable quota deferral/retry behavior.
5. Update `.env.example`, operational/integration docs, and add an offline provider/fallback contract verifier.

## Acceptance

- Episode transcript jobs use Cloudflare first by default and expose the actual provider after fallback.
- Timestamps are offset correctly and pass the existing transcript quality gate.
- Restart/source-integrity checkpoint behavior remains provider- and model-bound.
- Existing trailer timed-caption provider/provenance behavior is unchanged.
- Missing Cloudflare credentials produce a clear provider configuration failure or a configured Groq fallback; secrets never appear in API responses or logs.
- Typecheck, build, focused verification, and required CI pass.
- Production rollout is not reported as Cloudflare-active until the production account ID/token are installed and runtime health is verified.
