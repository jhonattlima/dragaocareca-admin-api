---
feature: Feat-24-validate-caption-render-on-vps
date: 2026-12-15
status: complete
---

# Feat-24 — Validate serial timed-caption render on VPS

API-owned post-release operational verification for Feat-23 profile revision 6. The promoted immutable image rendered approved DC336 media/transcript copies sequentially inside one isolated container under the production CPU/memory/swap limits, with network disabled and read-only inputs. It peaked at 405,782,528 bytes (~387 MiB), with zero swap, max events, and OOM. Waveform/caption/decode took 292.543/93.664/7.413 s. Full decode passed; output is H.264 Main/AAC-LC, 1280×1280, SAR 1:1, 84.92 s, 16,777,987 bytes, SHA-256 `a9802d8351fe592f954de1a9a479d0effbed3590c4ec8dca119e706846c09843`. Host available RAM briefly fell from ~2.65 GiB to ~2.28 GiB, then returned; PSI rose transiently and receded. The API remained healthy (<150 MiB observed) and feed root stayed HTTP 200 RSS. Temporary inputs/outputs/container were removed. No production database, media, candidate, or config was modified. This single observation cannot establish peak-hour or concurrent capacity.
