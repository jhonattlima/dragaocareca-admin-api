---
feature: Feat-27-preview-first-caption-certification
date: 2026-12-15
status: in-progress
---

# Feat-27 — Preview-first timed-caption certification

## Goal

Use the owner-approved visual/sync review of DC336, DC357, and DC362-short without requiring a 411-word annotation spreadsheet or inventing WER/onset/offset thresholds. Keep operator transcript correction and staging preview central to the workflow.

## Affected repositories and ownership

- `dragaocareca-admin-api`: owns caption eligibility, evidence schema, fallback behavior, config, and deployment.
- `dragaocareca-ecosystem`: records the cross-repository decision and evidence.
- No UI change is planned; Admin UI already exposes transcript editing, generated preview, and explicit YouTube upload.

## Contract and decisions from owner feedback

- Accept only the reviewed sample set as qualitative visual/synchronization evidence; do not report it as quantitative speech accuracy.
- Keep manual word corrections in the Admin UI workflow.
- Preserve hard structural checks: provider/model/contract/audio/transcript provenance, positive and ordered cue intervals, intervals within audio duration, valid rendered output, and exact runtime image identity.
- Keep worker/render concurrency at one. Use measured VPS evidence through 84.924 seconds. For longer/unmeasured cases, preserve trailer generation and use the validated waveform-only output when timed captions are not certified. Never reject a trailer because captions are unavailable.
- Remove reliance on arbitrary numerical WER/timing thresholds and the temporary unsafe test bypass only after the new evidence bundle is installed and verified against the promoted image. Preserve safe fallback if bundle/config is missing or mismatched.
- Do not change age-based candidate retention; post-Save unused-candidate cleanup is already implemented.

## Change and migration order

1. API branch: revise the evidence schema/parser and candidate quality gate; update offline verifier fixtures and operations docs. Support fail-closed waveform-only fallback.
2. API PR and CI: typecheck/build, focused verification, immutable candidate image, isolated smoke. No production config mutation until the workflow passes.
3. Promotion: deploy the new API image through its existing blue/green workflow, then install the reviewed evidence file and exact image digest through the API-owned VPS deployment path. Disable the temporary unsafe override only once the evidence file is accepted; verify captions, waveform fallback, preview, API health, and feed.
4. Ecosystem branch: record owner-approved sample IDs/hashes, operational constraints, and final API release evidence.

## Compatibility and rollback

- Existing candidates and transcripts remain untouched. Missing/mismatched evidence yields waveform-only trailer generation, never upload rejection.
- Keep existing manual transcript editing and explicit YouTube upload unchanged.
- Blue/green rollback restores the prior image/config snapshot if smoke or candidate preview fails.

## Data migration and verification ownership

- No database migration or production episode/media rewrite. Evidence is a private runtime file containing only sample hashes, review status, and capacity metadata.
- API owns structural/provenance/fallback verification and candidate image smoke. Ecosystem records review provenance and cross-service outcome. Owner has already accepted the three sample videos visually; no further word-by-word review is requested.
