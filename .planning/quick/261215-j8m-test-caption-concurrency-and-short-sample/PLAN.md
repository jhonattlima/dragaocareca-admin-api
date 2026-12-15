---
feature: Feat-19-test-caption-concurrency-and-short-sample
date: 2026-12-15
status: awaiting-owner-review
---

# Feat-19 — Test concurrent caption renders and a short review sample

## Goal

Use the exact current production image to evaluate two simultaneous, bounded trailer renders and generate a short real-audio timed-caption preview for owner review. Record the private candidate retention lifecycle accurately.

## Scope and safety

- API repository owns transcript/render implementation and candidate retention contract; ecosystem repository records cross-project status and decisions.
- Read-only source-media transfer from production; no production API job, database, candidate, media, or environment mutation.
- Local isolated containers with explicit CPU/memory caps. The image digest must match the latest production deployment.
- Use a short (<20 s) real trailer for the review sample; include transcript and hashes, and leave final quality judgement to owner.
- Do not enable candidate retention, disable unsafe mode, set a duration limit, or delete any existing candidates.
- Docs/evidence only; no runtime code change or deploy.

## Acceptance and evidence

- Explain the Generate trailer candidate/version lifecycle, cleanup eligibility/protection rules, and actual cleanup invocation points from source.
- Capture duration, hashes, validation, per-container memory peak/max/OOM counters for two concurrent renders. State limits honestly; no inference of production safety beyond evidence.
- Render the current-image short sample with synchronized timed captions, provide the Windows path, transcript, source/output hashes, and decode validation.
- Preserve open gates for owner review of the new sample and remaining retention/capacity decisions.

## Verification

- Cross-check retention statements against repository/service code and lifecycle verifier.
- Fully decode outputs and inspect media metadata.
- `git diff --check` passed; no deploy.
