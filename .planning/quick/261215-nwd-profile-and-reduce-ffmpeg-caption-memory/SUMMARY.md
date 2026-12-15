# Feat-23 — Profile and reduce FFmpeg timed-caption render memory

Date: 2026-12-15  
Repository: dragaocareca-admin-api  
Status: Merged and deployed through release run `49642133424`; VPS validation is recorded in Feat-24.

## Code change

- Add `-threads:v 1` to the base waveform render and timed-caption render argument builders.
- Increment `TRAILER_RENDER_VISUAL_PROFILE.revision` from 5 to 6.
- Extend the render-profile verifier to assert the thread bound in both argument lists.

## Validation

Using the exact current image and approved local DC362/DC336 media with network disabled, read-only inputs, one CPU, 768 MiB memory, 1,536 MiB memory+swap, serial jobs, and disk-backed output:

- DC362 short sample: baseline and filter thread settings saturated the 768 MiB limit. One encoder thread peaked at 458,317,824 B (~437 MiB), with zero swap, max events, or OOM.
- DC336 long sample (84.92 s): peak 501,284,864 B (~478 MiB), zero swap, max events, or OOM. H.264 Main/AAC-LC, 1280×1280, SAR 1:1, 84.924 s; full decode passed.
- Long output: 16,777,420 B, 3,032 B smaller than approved. SSIM overall 0.997357; representative frame comparison visually indistinguishable.
- `npm run typecheck` passed.
- `npm run verify:trailer-render-profile` passed.

## Operational boundary

No VPS render/deploy or production mutation occurred. This is serial isolated capacity evidence; it does not prove peak-load or concurrent capacity. Keep renders serial, `TRAILER_CAPTION_UNSAFE_TEST_MODE=true`, and `TRAILER_CANDIDATE_RETENTION_DAYS` unset. Release the code only through the protected PR and normal API CI/CD flow, then verify promotion and health.
