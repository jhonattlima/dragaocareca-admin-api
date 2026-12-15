---
feature: Feat-21-measure-serial-caption-render-vps-limits
date: 2026-12-15
status: complete
---

# Feat-21 — Serial caption capacity under VPS limits

## Result

The 84.92-second DC336 render completed locally on the exact current production image, with 1 CPU, 768 MiB memory, and 1,536 MiB total memory+swap (matching the active VPS container). It passed full decode and was byte-identical to the owner-approved output: 16,780,452 bytes, SHA-256 `906d6c63e2b13ee3b4795459148cee7bafe875784401ee568b3e0af8eff2105f`.

The cgroup peak reached the 805,306,368-byte limit. `memory.events` recorded 60,353 `max` events and zero OOM/OOM-kill events. About 25 MiB swap was observed near completion. It proves one render can finish at the current resource cap, but shows no memory margin for concurrent jobs or peak host contention.

## Read-only VPS observations

- Host: 3.8 GiB RAM, 2.5 GiB available; 2 GiB swap, 234 MiB used.
- Memory pressure averages: 0.00 at 10/60/300 seconds at the observation time.
- Combined Admin API container: 90.6 MiB / 768 MiB, 0.70% CPU at observation.
- Docker limits: 805,306,368-byte memory, 1,610,612,736-byte memory+swap, 1 CPU.
- Blue-green starts the candidate without background workers and stops the old combined API before enabling workers in the replacement. This avoids deployment-induced overlap; it does not measure peak production load.

## Decision and remaining work

Keep trailer candidate rendering serial and retain `TRAILER_CAPTION_UNSAFE_TEST_MODE=true`. No production render or configuration change occurred. `TRAILER_CANDIDATE_RETENTION_DAYS` remains unset; the owner still needs to decide whether abandoned stale candidates should expire by age and after what period. Feat-20's post-Save cleanup and existing superseded-candidate cleanup remain active.

See [the API recertification report](../../../docs/feat-03-groq-caption-recertification.md). `git diff --check` passed; no runtime tests or deployment were needed for this documentation/evidence package.
