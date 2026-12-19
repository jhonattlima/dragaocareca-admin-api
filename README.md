# dragaocareca-admin-api

## Context First (AI / Agent)
Before making changes, read:
- `.planning/PROJECT.md`
- `.planning/STATE.md`
- the relevant files under `.planning/codebase/`

`.planning/` is the canonical project context. It contains architecture, constraints, milestones, deferred work, and the VPS runbook.

Node.js backend for Dragao Careca admin, with SQLite episode storage, dynamic RSS feed generation, and shared media/reference assets.

## Production deployment (VPS)

Production releases are owned by this repository's protected GitHub Actions
workflow. Merge to `main` runs the API checks, publishes an immutable image,
deploys a candidate, validates it, and performs the app-owned blue/green
promotion. Caddy has its own API-owned workflow and is not restarted by an API
release. Persistent data remains under `/srv/dragaocareca/data`; secrets stay
on the VPS or in protected GitHub environments and never enter Git. See
[`ops/README.md`](ops/README.md) for the live release and recovery procedures.

Workspace layout:
- `/home/jhonatt/repos/dragaocareca-ecosystem/apps/dragaocareca-admin-api`
- `/home/jhonatt/repos/dragaocareca-ecosystem/apps/dragaocareca-admin-ui`

Telegram launch notifications:
- queueing/deduping happens in the backend episode lifecycle
- delivery uses `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`
- the worker polls pending launches on startup and every `TELEGRAM_POLL_INTERVAL_MS`
- the private API-to-bot payload includes the episode-specific `image_url`, derived from the canonical media layout
- the bot uses that URL to publish the launch as a photo and pins the resulting Telegram message
- the API marks the notification sent only after the bot acknowledges delivery; failures remain available for retry

Spotify metrics:
- authenticated snapshot endpoint: `GET /v1/metrics/spotify`
- connector is enabled with `SPOTIFY_METRICS_ENABLED=true`
- credentials come from the `SPOTIFY_*` env vars in `.env.example`

YouTube metrics:
- authenticated snapshot endpoint: `GET /v1/metrics/youtube`
- connector is enabled with `YOUTUBE_METRICS_ENABLED=true`
- uses YouTube Analytics OAuth credentials from the `YOUTUBE_*` env vars in `.env.example`
- the worker stores one completed-day sample per day in SQLite so the dashboard can compare 7/30/90-day windows instantly

## Setup

1. Copy `.env.example` to `.env.dev` for local development, or `.env.production` for production deployment, and set values.
2. SQLite is created automatically on startup under `data/database/`.
3. Install deps: `npm install`
4. Run dev server: `npm run dev`

## Public contact and feed identity

The production feed and public API use `dragaocarecaoficial@gmail.com` as the
public managing-editor, owner, and contact address. Configure the corresponding
`FEED_MANAGING_EDITOR`, `FEED_ITUNES_AUTHOR`, `FEED_ITUNES_OWNER_EMAIL`, and
`PUBLIC_EMAIL` variables in the environment used by each deployment.

The former `contato@dragaocareca.com` address remains an incoming Cloudflare
Email Routing alias to that Gmail account; it is not the API's public contact
identity. Keep production values in the ignored `.env.production`/deployment
secret store and never commit them.

## Production Checklist

- `NODE_ENV=production`
- `AUTH_BYPASS=false`
- `GOOGLE_CLIENT_ID` and `JWT_SECRET` set
- `ALLOWED_GOOGLE_EMAILS` populated if you want to restrict login
- `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, and `TELEGRAM_POLL_INTERVAL_MS>0` set for launch notifications
- `META_SYSTEM_USER_ACCESS_TOKEN` set to a Meta token whose debug type is `SYSTEM_USER` when Instagram/Facebook trailer publication is enabled

## Meta social publication operations

The production publisher uses only `META_SYSTEM_USER_ACCESS_TOKEN`. Do not
configure obsolete user, Page, or Instagram access-token variables as a normal
production fallback. The token must belong to the configured Meta business
system user, be assigned to the target Facebook Page and linked professional
Instagram account, and include the Page/Instagram publication permissions.

After changing the token, restart the API container and perform a
**read-only** verification through authenticated `GET
/v1/meta-connection/status`. A usable configuration reports a valid token,
validated Page identity and Instagram linkage, and `ready` gates for both
Instagram and Facebook. A `USER` token that expires soon is intentionally
blocked before it can interrupt a scheduled publication.

Social effects store a snapshot of title, summary, mentions, and at most 30
hashtags. The save flow refreshes any undelivered effect from a draft before
delivery. For an already-published legacy post whose snapshot begins with
`[Draft`, never reset or requeue the effect before its remote post has been
retired: that would create a duplicate. Facebook video metadata can be updated
or, if necessary, replaced. The current Meta production permissions may not
allow API deletion of a published Instagram Reel; delete that Reel manually in
Instagram first, then run the controlled requeue/republication recovery.

## Google Authentication

Required env vars:
- `GOOGLE_CLIENT_ID`: OAuth client id used by Google Identity Services in frontend.
- `JWT_SECRET`: secret used to sign backend access tokens.
- `JWT_EXPIRES_IN`: optional, default `12h`.
- `ALLOWED_GOOGLE_EMAILS`: optional comma-separated allowlist; if empty, any verified Google email is accepted.

Login flow:
1. Frontend gets Google ID token (`credential`) from Google Sign-In.
2. Frontend sends `POST /v1/auth/google` with `{ "idToken": "..." }`.
3. Backend verifies token with Google, checks allowlist, returns `{ accessToken, user }`.
4. Frontend sends `Authorization: Bearer <accessToken>` on protected routes.

## Endpoints

Public:
- `GET /health`
- `GET /v1/feed` (dynamic: only episodes with `pubDate <= now`)

Authenticated:
- `POST /v1/auth/google`
- `GET /v1/auth/me`
- `GET /v1/episodes`
- `GET /v1/episodes/:episodeId`
- `POST /v1/episodes`
- `PUT /v1/episodes/:episodeId`
- `GET /v1/feed/preview` (includes future episodes)
- `GET /v1/feed/status`
- `GET /v1/meta-connection/status`
- `GET /v1/assets/cover-mosaic.json`
- `GET /v1/assets/cover-mosaic.svg`

## Final Trailer Video

Use authenticated `POST /v1/episodes/:episodeId/trailer-video` with one `multipart/form-data` field named `file` to upload or replace an episode's final MP4 trailer video. The server accepts MP4 only, enforces `EPISODE_TRAILER_VIDEO_MAX_BYTES` (default `524288000`, or 500 MiB), and derives the only final filename itself: `episodes/{episodeId}/trailer.mp4`. Clients must never send a filesystem path or choose a destination filename.

This video is distinct from the existing audio `trailer` artifact. Use the protected artifact-job selector `trailer-video` to archive only the canonical final `trailer.mp4`. Replacements are allowed; after a replacement, `trailerVideoSyncStatus` can be `manual-sync-required`, which means an administrator must explicitly re-sync the final video publication. Uploading never calls YouTube.

## Optional Full-Episode Video

Use authenticated `POST /v1/episodes/:episodeId/episode-video` with a multipart `file` field to stage an optional full-episode MP4. The file remains private in staging until the episode is created or updated with Save; only then is it promoted under a server-generated unique filename and exposed through `/media`. Replacing a saved video keeps the old canonical file until the database commit succeeds. `DELETE /v1/episodes/:episodeId/episode-video/staging` discards only the pending upload.

`EPISODE_VIDEO_MAX_BYTES` controls the streaming upload limit and defaults to `2147483648` bytes (2 GiB). The RSS keeps the MP3 as its primary `<enclosure>` and adds `podcast:alternateEnclosure` only for a saved, existing MP4. This tag advertises the alternate asset; it does not guarantee playback support in every podcast app.

Production preflight on 2026-12-19 reported `11G` available on `/` (`df -h`). At the 2 GiB configured ceiling, a max-size replacement can temporarily need up to roughly 6 GiB (old file, staged file, and promoted candidate) before cleanup. Recheck free space and the configured ceiling immediately before deployment; do not infer current capacity from this dated snapshot.

## AI Trailer Render Profile

The API-owned default profile for generated trailer candidates is
`square-reels-karaoke-v2`. The candidate worker consumes
`TRAILER_RENDER_VISUAL_PROFILE` and its fixed FFmpeg argument builders rather
than defining a second visual profile.

The profile produces a 1280×1280 square H.264 Main/AAC MP4 with square pixels
and fast-start metadata. It uses one centered cyan-to-magenta cline waveform
above a reserved bottom caption zone. When reviewed timed word cues are
available, captions use bundled Montserrat ExtraBold at a consistent 75 pt,
white text with red karaoke fill, at most two lines per timed card, and 35 px
horizontal padding. Long phrases are split into consecutive cards rather than
shrinking the font. Every card uses the same center point in the reserved
caption area below the waveform. Unavailable captions do not change the
waveform-only path.
The bundled font is under SIL Open Font License 1.1 (`assets/fonts/OFL.txt`).

Verify the profile contract with `npm run verify:trailer-render-profile`; run a
private fixture render with `npm run build` and
`node dist/scripts/render-trailer-profile-fixture.js --fixture-root <root>
--cover <cover-path> --audio <audio-path> --output <empty-root>
--captions <optional-ass-file>`. Input and output paths must resolve inside the
fixture root. The script validates square
dimensions, codec tags, sample aspect ratio, duration, and full decode. It does
not mutate canonical episode media or publish to any destination.

Timed-caption eligibility requires the current Groq contract, matching audio
and transcript provenance, structurally valid cue intervals, an approved
visual/synchronization sample set, and a matching runtime-image capacity
record. The owner can correct occasional word-recognition errors in the Admin
UI transcript and inspect the staged preview before explicitly uploading to
YouTube. Visual review does not establish a numeric word-error or timing-error
threshold. If evidence is missing, the image differs, a cue is invalid, or the
trailer exceeds measured serial capacity, generation still succeeds with the
validated waveform-only output.

### Trailer title and hashtags

The authenticated publication flow accepts the editable title prefix and up to
three validated hashtags separately. The API assembles the final YouTube title
(`title + hashtags`) and enforces YouTube's 100-Unicode-character limit. The
requested title, summary, and hashtags are retained in the job snapshot while
the provider digest tracks only the metadata sent to YouTube, so retries do not
lose hashtags.

Saving publication metadata for a trailer that is already `public_confirmed`
also performs a provider metadata reconciliation. This allows an operator to
correct a trailer that was published without its hashtags without uploading a
duplicate video: reopen the episode in `admin-web`, set the desired hashtags,
and save again.

## Legacy Import

Import old `all_episodes.json` into SQLite:

```bash
npm run import:episodes -- "/home/jhonatt/repos/dragaocareca-ecosystem/apps/dragaocareca-admin-api/data/all_episodes.json"
```

The importer supports both array and object JSON shapes and upserts by `episodeId`.

## Shared Data Folders

- `data/database/`: SQLite database files and WAL sidecars
- `data/feed/`: feed comparison snapshots and reference XML exports
- `data/generated/`: derived assets such as the cover mosaic SVG

## Telegram Bot

Required env vars:
- `TELEGRAM_BOT_TOKEN`
- `TELEGRAM_CHAT_ID`
- `TELEGRAM_API_BASE_URL` (optional, defaults to `https://api.telegram.org`)
- `TELEGRAM_POLL_INTERVAL_MS` (optional, defaults to `60000`; set `0` to disable the worker)

Notes:
- keep launch notifications backend-side only
- do not move feed or scheduling rules into the frontend

## Spotify Metrics

Use the authenticated `GET /v1/metrics/spotify` route to fetch a live snapshot from Spotify creator analytics.
Pass `?days=90`, `?days=30`, or `?days=7` to switch the lookback window.

Required env vars:
- `SPOTIFY_METRICS_ENABLED`
- `SPOTIFY_PODCAST_ID`
- `SPOTIFY_CLIENT_ID`
- `SPOTIFY_SP_DC`
- `SPOTIFY_SP_KEY`

Optional env vars:
- `SPOTIFY_METRICS_BASE_URL`
- `SPOTIFY_METRICS_TIMEOUT_MS`

If the connector is disabled or credentials are missing, the route returns a structured error snapshot instead of failing the request.

## YouTube Metrics

Use the authenticated `GET /v1/metrics/youtube` route to fetch a live snapshot from YouTube Studio analytics.
Pass `?days=90`, `?days=30`, or `?days=7` to control the current comparison window; the response includes a longer history so the frontend can switch ranges without another backend call.

Required env vars:
- `YOUTUBE_METRICS_ENABLED`
- `YOUTUBE_CLIENT_ID`
- `YOUTUBE_CLIENT_SECRET`
- `YOUTUBE_REFRESH_TOKEN`

Optional env vars:
- `YOUTUBE_CHANNEL_ID`
- `YOUTUBE_ANALYTICS_BASE_URL`
- `YOUTUBE_DATA_BASE_URL`
- `YOUTUBE_METRICS_TIME_ZONE`
- `YOUTUBE_METRICS_TIMEOUT_MS`
- `YOUTUBE_METRICS_SAMPLE_INTERVAL_MS`

Suggested metrics in the dashboard:
- views
- estimated watch time
- net subscribers
- average view duration
- likes
- comments
- shares

If the connector is disabled or credentials are missing, the route returns a structured error snapshot instead of failing the request.
