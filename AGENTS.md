# AGENTS.md - dragaocareca-admin-api

## Mandatory Context Loading
1. Read `.planning/PROJECT.md` and `.planning/STATE.md` before any implementation.
2. Read the relevant `.planning/codebase/*.md` files before changing an established subsystem.
3. Use `.planning/` as the source of truth for architecture, constraints, milestone history, and deferred work.

## High-Signal Rules
- Keep feed generation server-side.
- Any code or data change that affects generated feed output must be deployed to production after local verification. Before deployment, follow `dragaocareca-deploy` policy and the Hostinger VPS skill, including any required fresh exact-command approval; never bypass a deployment safety gate.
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
