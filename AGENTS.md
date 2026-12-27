# AGENTS.md - dragaocareca-admin-api

## Mandatory Context Loading
1. Read `.planning/PROJECT.md` and `.planning/STATE.md` before any implementation.
2. Read the relevant `.planning/codebase/*.md` files before changing an established subsystem.
3. Use `.planning/` as the source of truth for architecture, constraints, milestone history, and deferred work.

## High-Signal Rules
- Before changing runtime/data contracts, read `docs/ARCHITECTURE-BASELINE-20261205.md`, fetch the current default branches and inspect the actual consumer source. Distinguish deployed observations, main, proposed PR behavior and historical docs; a merged PR does not prove deployment.
- Preserve the deployed single-process `node dist/server.js` default until a coordinated deploy explicitly selects `http`/`worker`. Never remove existing workers merely by updating the image, or run two combined processes as blue/green slots.
- Treat a failing old verifier as a contract investigation: compare current producer, consumers and newer regression tests before changing either business code or expected results. Candidate preparation is private; final Save owns publication snapshots. Promotion revisions include metadata and must not be reconstructed from media SHA alone.
- Keep feed generation server-side.
- Any code or data change that affects generated feed output must be deployed to production after local verification. Follow the Hostinger VPS skill and the owning repository's release workflow, including any required fresh exact-command approval; do not depend on `dragaocareca-deploy` for app or Caddy releases.
- Do not move scheduling/feed rules to frontend.
- Respect auth toggles:
  - backend `.env.dev`: `AUTH_BYPASS`
  - frontend env: `authBypass`
- Prefer minimal-scope changes and verify with `npm run typecheck` / `npm run build`.
- Telegram launch notifications live in the backend service:
  - queue + dedupe in `src/services/launch-notification.service.ts`
  - delivery in `src/services/telegram.service.ts`
  - startup worker in `src/workers/launch-notification.worker.ts`
- Use the WSL workspace layout:
  - `/home/jhonatt/repos/dragaocareca-ecosystem/apps/dragaocareca-admin-api`
  - `/home/jhonatt/repos/dragaocareca-ecosystem/apps/dragaocareca-admin-ui`

## Feature identification and delivery

- Before an implementation package starts, obtain the next unused ecosystem ID (`Feat-NN`) from `/home/jhonatt/repos/dragaocareca-ecosystem/.planning/FEATURE-REGISTER.md`. Use one ID across all repositories in the same cross-repository package; never guess or reuse an ID.
- Use `Feat-NN-short-kebab-title` for the feature branch and include the same ID/title in local GSD artifacts, commits, and PR title/body.
- Create this repository's feature branch from the latest protected remote default branch (`main`), not from another feature branch or a stale local branch.
- Keep each independent repository's changes on its own feature branch and deliver through a PR into that repository's default branch. Merge after required review/checks pass; then delete the feature branch locally and remotely when safe.

## PR review, merge, and deployment authorization

- Before opening each PR created by the agent, finish local verification and run the five local reviewers sequentially: Donatello (Quality), Leonardo (Security), Raphael (Performance), Michelangelo (Maintainability), and Splinter (Test Coverage). Fix any rejection and repeat the panel; open the PR only after all five approve.
- Once all five approve and the required GitHub checks are green, the agent is authorized to merge without asking for another confirmation.
- After merge, deploy runtime, API-contract, or production-configuration changes through this repository's release workflow. Track it to completion and verify health/readiness plus applicable smoke checks. Documentation-only changes do not need a deployment.
- For API-contract changes, verify affected consumers and preserve deployment compatibility/order. If a reviewer or required check fails, do not merge or deploy until it is fixed and validated again.
