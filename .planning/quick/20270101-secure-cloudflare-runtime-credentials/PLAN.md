---
feature: Feat-37-secure-cloudflare-runtime-credentials
status: in-progress
---

# Feat-37 — Secure Cloudflare runtime credentials

## Scope

Extend the existing Admin API production release workflow so production-scoped Cloudflare credentials can be installed safely into the private API runtime environment, allowing the Cloudflare provider shipped in Feat-36 to become active. Preserve Groq fallback and the current blue-green release behavior.

## Implementation

1. Read `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` from the GitHub Actions `production` environment only.
2. Base64-encode each value as a single transport line over SSH stdin. The remote script removes temporary Base64 variables after decoding, keeps decoded credentials in non-exported shell variables, and passes them explicitly to the env updater. Never include raw values in shell arguments, logs, repository files, image build args, or artifacts.
3. Add a small private-env updater that validates the 32-hex Cloudflare Account ID, atomically edits only the three Cloudflare/provider entries, preserves other variables, tightens the file to owner-only permissions, and emits no secret value.
4. When both secrets are empty, leave the remote runtime env untouched. When exactly one is present, fail before candidate startup. When both are present, set the configured provider to `cloudflare` and retain the Groq credentials for fallback.
5. Add offline tests for all three cases and include them in release CI. Update operations docs with the GitHub secret names and activation behavior.

## Safety and compatibility

- No changes to API/worker contracts, database, feed, transcript artifacts, or trailer captions.
- Current production remains unchanged when GitHub secrets are absent.
- Candidate deployment and smoke test run with the updated private env; route promotion remains gated by existing checks.
- The secret token needs only Workers AI permission for the `/accounts/{account_id}/ai/run/{model}` API; do not use a broad Cloudflare global API key.
- After both production secrets are installed and the release succeeds, the owner runs one short controlled transcription through the Admin UI. Confirm the transcript completes with `provider=cloudflare` in the request state/logs, without recording credential values; a Groq fallback means activation is not yet verified.

## Acceptance

- Tests prove absent secrets are a no-op, partial secret pairs fail without modifying the env file, and complete secrets atomically update the Cloudflare settings while preserving unrelated lines.
- Typecheck, build, release CI, VPS candidate smoke test, and blue-green promotion pass.
- A controlled production transcription confirms Cloudflare is the selected provider.
- No real Cloudflare token is required for automated test fixtures.
