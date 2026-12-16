---
feature: Feat-27-preview-first-caption-certification
date: 2026-12-16
status: complete
---

# Feat-27 — Preview-first timed-caption certification

## Result

The owner accepted the visual appearance and synchronization of the DC336, DC357, and DC362-short previews. The owner does not need to complete a word-level annotation sheet. Occasional speech recognition errors remain manually editable in the Admin UI transcript before preview regeneration.

Admin API PR #34 merged as `a4a5534bc0e0068681fadf124775681bbb667c79`; release run [49679602669](https://github.com/jhonattlima/dragaocareca-admin-api/actions/runs/49679602669) passed CI, deployed the immutable image, smoke-tested the VPS candidate, and promoted it.

## VPS measurement and activation

The exact production image `sha256:dee06486124530f80bd367300f68b73acb146f5cbd954e017c07c9680cff9577` rendered the longest current sample, DC336 (84.924082 s), in isolation with read-only inputs, no network, one CPU, 768 MiB RAM, swap disabled, and temporary output. The render and full decode completed successfully.

- cgroup `memory.peak`: 412,459,008 bytes (~393 MiB)
- cgroup swap peak: 0 bytes
- OOM kill events: 0; Docker `OOMKilled=false`
- output: H.264 Main/AAC-LC, 1280×1280, SAR 1:1, 84.92 s; full decode passed
- API `/ready`: 200; `feed.dragaocareca.com`: 200 after activation

The evidence loader and eligibility gate were exercised inside the exact image with the final bundle; the gate accepted the exact digest. The bundle is installed privately at `/var/lib/dragaocareca/trailer-caption-evidence.json`. Its SHA-256 is `ced6f9749e2982836b3ceffc2e66e311744093d054ddfb28fb9e931d08b8632d`. Production now has `TRAILER_CAPTION_UNSAFE_TEST_MODE=false`, `TRAILER_CAPTION_EVIDENCE_PATH=/var/lib/dragaocareca/trailer-caption-evidence.json`, and the matching `TRAILER_CAPTION_RUNTIME_IMAGE_DIGEST`. The previous environment file was preserved as a mode-600 backup. The API container had a short restart window with refused requests; health and feed recovered and were verified.

## Behavior and limits

- Structural timestamp, transcription provenance, review-set hash, duration, and exact-image capacity checks remain enforced.
- Trailer generation is never blocked by unavailable timed captions; missing/mismatched evidence and durations over 84.924082 s use waveform-only output.
- Caption rendering remains serial. No concurrent or host-peak capacity claim is made.
- No database, episode, trailer candidate, or production media was changed by certification.
- Age-based candidate retention remains unset and unchanged; existing post-Save unused-candidate cleanup is unaffected.

See [`docs/feat-03-groq-caption-recertification.md`](../../../docs/feat-03-groq-caption-recertification.md) and [the owner review record](../../../docs/trailer-caption-review-feat-27.json).
