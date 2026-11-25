# Guild member identity

The Guild uses independent opaque `guild_…` sessions, hashed at rest, with explicit revocation and fresh member role/status checks. These are never podcast administrator JWTs. Existing podcast admin endpoints retain their original middleware. Migration `002-guild-member-auth` is explicit/additive and preserves the deployed001checksum; run `migrate:guild -- --database /absolute/existing.sqlite --apply` only in the coordinated rollout.

Telegram OIDC Authorization Code + PKCE verifies RS256/JWKS, issuer, audience, expiry, nonce, callback, one-time state and provider-verified phone. Existing identity wins; otherwise exactly one imported verified-provider contact match is required, including Brazilian eight/nine-digit phone variants. Ambiguous/unknown/blocked accounts fail safely. Google is optional, requires verified email, and unknown users enter pending membership. Seven imported accounts without contact need assisted onboarding in a later administration slice; no invented identity bindings.

Configuration stays server-side: `GUILD_ALLOWED_ORIGINS` (comma-separated exact member-site origins), `GUILD_SESSION_SECONDS` (default/max400days), `GUILD_TELEGRAM_CLIENT_ID`/`GUILD_TELEGRAM_CLIENT_SECRET` (fallback to existing TELEGRAM names), optional `GUILD_GOOGLE_CLIENT_ID`/`GUILD_GOOGLE_CLIENT_SECRET`. BotFather must allow the preview origin and exact `/auth/telegram/callback`. No WhatsApp channel is advertised until a real provider is configured. Secrets never enter provider metadata responses or V2.

The V2 server alone holds the HttpOnly/SameSite=Lax secure host-only cookie; callback PKCE cookies are separate and one-use. API `/me` returns only the authenticated member's private profile. Private proof images require owner, authorized shared-health membership, or Guild administrator; pending/blocked users cannot access private proofs. Public file ingress still rejects private IDs. Files stay outside public media storage.

Verification: `npm run verify:guild-auth` exercises signed fake providers, token/PKCE/state/nonce/replay rejection, identity ambiguity, pending/blocked states, session expiry/logout and HTTP cross-auth/file boundaries. No real providers or production data are touched. Real Telegram login remains an explicit operational acceptance gate after owner URL registration. This authentication slice does not yet enable missing community/game APIs and is not independently deployed.

## Google/Telegram addresses — owner configuration 2026-11-25

Owner created a separate Google Web client for Guild login and registered both redirects:
- Preview: `https://guilda-v2.76.13.229.58.nip.io/auth/callback`
- Definitive: `https://guilda.dragaocareca.com/auth/callback`

Use GUILD_GOOGLE_CLIENT_ID/SECRET only server-side, distinct from existing podcast admin/YouTube credentials. Both origins belong in GUILD_ALLOWED_ORIGINS; origins have no callback path. Google callbacks use `/auth/callback`; Telegram callbacks use `/auth/telegram/callback`. Definitive DNS/TLS/service routing and real provider round-trip remain rollout work, not proved by registration. No main-domain cutover implied. BotFather Telegram registration was deferred earlier; Google confirmation alone does not prove Telegram configuration.

Credentials were confirmed populated in the owner's ignored local API `.env.dev`, without printing/copying values into Git. Preview deployment must transfer selected Guild variables privately and preserve live production environment; never replace production wholesale with dev. A Google/Telegram second identity can currently resolve a unique verified matching contact; explicit authenticated cross-contact account-linking still needs implementation and verification before advertising arbitrary dual-provider fallback for every migrated member.
