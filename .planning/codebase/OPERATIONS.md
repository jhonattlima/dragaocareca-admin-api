# Operations Runbook

**Last updated:** 2026-07-28

## VPS prerequisites

- Node.js 18+ and npm
- `ffmpeg`, `python3`, `python3-pip`, `python3-venv`, `build-essential`, and `curl`
- `python3 -m pip install -r requirements-vps.txt` when Spotify metrics are enabled
- Writable `data/database/`, `data/media/`, and `data/generated/` paths
- Outbound internet access when Gemini providers are enabled

Use `scripts/bootstrap-vps.sh` for the full bootstrap or `scripts/install-vps-deps.sh` for worker dependencies only.

## Embedded episode MP3 metadata

`Save Episode` (create and edit) writes ID3v2.4 tags to the main MP3 after staged media promotion and before save/publication. Title uses `DC {episodeNumber} - {type if present} - {title}`; this does not change the canonical title used by the feed. Artist combines participant names and structured/plain guest names, removes duplicates and sorts in Portuguese. Track uses episodeNumber, never episodeId. Genre is `Podcast`; Album Artist is `Dragão Careca`. The uploaded JPEG is embedded as the single Front Cover picture. The release date is stored in the date/TDRC field as YYYY-MM-DD; players may label/display its year separately.

```bash
EPISODE_AUDIO_ALBUM=Season 4
EPISODE_AUDIO_TIME_ZONE=America/Sao_Paulo
```

Change the album env value for the next season. Tagging copies encoded audio without re-encoding, verifies the tags/cover/audio fingerprint, replaces the MP3 atomically and updates the saved duration/byte count. Failed persistence restores the previous MP3; delivery failures after the DB commit retain the new tags. Hidden `.audio-before-tags-*.mp3` files are rollback hardlinks; a process crash can retain one for recovery. No historical batch rewrite runs at deployment. Missing legacy audio remains editable; an existing audio requires JPEG cover and episodeNumber. Temporary files require room for one MP3 plus cover on the same filesystem.

Speech checkpoint identity now hashes encoded audio packets rather than whole-file ID3 bytes, so metadata edits preserve in-flight speech progress. Checkpoint format v2 regenerates older cached identities as needed; existing final transcripts remain intact. Verify with `npm run verify:episode-audio-tags` and `npm run verify:transcription-checkpoints`.

## Episode AI configuration

Full-episode transcription uses Cloudflare Workers AI Whisper Large v3 Turbo first, then falls back to Groq on provider or output failure. Episode audio is processed in sequential five-minute chunks. Completed text and Groq quota retry deadlines are persisted under `data/generated/transcription-checkpoints` (next to the configured private trailer-candidates root). Keys bind the SHA-256 of the audio, provider/model, language and chunk duration, so a replaced source or provider cannot reuse stale text. WAV chunks remain temporary and are removed after each attempt. Production credentials are provided as `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` GitHub Actions secrets in the `production` environment; the release workflow installs them into the private runtime env file and selects Cloudflare only when both are present. If neither is configured, the existing runtime config is unchanged; a partial pair fails before candidate startup. Timed trailer captions remain on the calibrated Groq word-timestamp contract.

When Groq returns its hourly audio-seconds quota error with some quota remaining, only the rejected episode chunk is split into bounded subchunks. Successful subparts are checkpointed and reused after the provider cooldown; no adaptive split is attempted when Groq reports exhausted quota or omits the remaining-quota details.

```bash
EPISODE_TRANSCRIPTION_ENABLED=true
EPISODE_TRANSCRIPTION_PROVIDER=cloudflare
EPISODE_TRANSCRIPTION_LANGUAGE=pt
EPISODE_TRANSCRIPTION_TIMEOUT_MS=7200000

GROQ_API_KEY=replace-with-secret
EPISODE_TRANSCRIPTION_CLOUDFLARE_MODEL=@cf/openai/whisper-large-v3-turbo
CLOUDFLARE_ACCOUNT_ID=replace-with-account-id
CLOUDFLARE_API_TOKEN=replace-with-workers-ai-token
EPISODE_TRANSCRIPTION_GROQ_MODEL=whisper-large-v3-turbo

# Summary and hashtag authoring are separate from speech transcription
EPISODE_SUMMARY_ENABLED=true
GEMINI_API_KEY=replace-with-secret
EPISODE_SUMMARY_PRIMARY_PROVIDER=gemini
EPISODE_SUMMARY_PROVIDER=groq
YOUTUBE_HASHTAG_PRIMARY_PROVIDER=gemini
YOUTUBE_HASHTAG_PROVIDER=groq
EPISODE_SUMMARY_GEMINI_MODEL=gemini-3.6-flash
EPISODE_SUMMARY_GEMINI_THINKING_LEVEL=low
EPISODE_SUMMARY_PROMPT_VERSION=4
```

Provider keys and selection are server-side only. Full-episode transcription uses Cloudflare Workers AI first and falls back to Groq; trailer transcription for timed captions remains on the calibrated Groq word-timestamp path. There is no local Whisper/WhisperX alignment runtime. Trailer timed-caption eligibility uses the current Groq timestamp contract, provenance checks, structurally valid cue intervals, an owner-reviewed visual/synchronization sample set, and capacity evidence for the exact runtime image. The production evidence file is `/var/lib/dragaocareca/trailer-caption-evidence.json`; set `TRAILER_CAPTION_EVIDENCE_PATH` to this path and `TRAILER_CAPTION_RUNTIME_IMAGE_DIGEST` to the active immutable image digest. `TRAILER_CAPTION_UNSAFE_TEST_MODE=false` is the certified production setting. On 2026-12-16, image `sha256:dee06486124530f80bd367300f68b73acb146f5cbd954e017c07c9680cff9577` rendered DC336 serially at 84.924082 s with a 412,459,008-byte cgroup peak, 0 swap and 0 OOM; full H.264/AAC square-output decode passed. The operator can correct recognized words in Admin UI and inspect the staged preview before explicit YouTube upload. Missing or mismatched evidence falls back to waveform-only output; it does not block trailer generation. Keep speech requests sequential and caption renders serial on the 4 GB VPS. HTTP 429 leaves an episode draft `pending`, with its progress, a quota-wait message, and durable `transcriptRetryAt`; the worker polls at most every 30 seconds and respects the retry deadline. The protected transcription status endpoint exposes that timestamp additively. Per-chunk logs record provider latency, chunk duration/depth, and result without transcript text. Restart recovery scans existing pending/processing drafts and continues their checkpoints without blocking HTTP startup. Permanent failures stay `error` for operator correction. Text-only checkpoints are retained for reuse; they contain no WAV/MP3 copies.

## Runtime contract

1. Audio upload queues transcription.
2. The transcript provider writes `transcript.txt` and marks `episode.state.json` as complete.
3. Summary generation starts only after transcription and writes draft `summary.txt`.
4. The final database summary remains operator-owned and is saved only through the episode form.

The production RSS feed guides the summary prompt's style but is never fetched by a job and is not factual input. Status snapshots expose the provider actually used for transcript, summary, and hashtag authoring; the UI must not infer it from configuration.

## Post-promotion disk cleanup

The independent Admin API release workflow may retire the stopped legacy API
container after the newly promoted combined runtime passes `/ready`, and only
when the filesystem has less than 5 GiB free. It removes the container without
`-v`; database, media, generated files, runtime health state, and mounted
directories remain. Its image is removed only by exact image ID and only if no
other container references it. This is a space-pressure cleanup, not a
blue-green slot switch: the API and its internal workers remain one combined
runtime. Once the legacy container is retired, use an immutable image release
to roll back instead of expecting that container to be startable.

## Meta social-publication configuration and recovery

Production Facebook/Instagram publication is configured with
`META_SYSTEM_USER_ACCESS_TOKEN`; legacy `META_USER_ACCESS_TOKEN`,
`META_PAGE_ACCESS_TOKEN`, and `META_INSTAGRAM_ACCESS_TOKEN` are not part of
the normal deployment profile. Generate the credential from the Meta Business
system user that has the target Facebook Page and linked professional Instagram
account assigned. The token debug response must report `type: SYSTEM_USER`;
do not place a short-lived `USER` token in the system-user variable.

Keep these values private in the ignored production environment file. After a
token change, recreate only the API service and verify the authenticated
`GET /v1/meta-connection/status` response. Both publication gates must be
`ready`; a token with fewer than seven days remaining is deliberately blocked
before the workers can start a social upload.

The social effects retain their caption snapshot so retries do not rebuild
unreviewed copy. Finalizing an episode refreshes only effects that have not
been published. If an old published post contains `[Draft ...]`, first inspect
the exact remote ID and final episode metadata. Do not clear the local remote
ID or requeue while the incorrect remote post exists. Correct Facebook fields
in place when Meta accepts it; otherwise replace the Facebook video. Published
Instagram Reels can require manual deletion in Instagram because the current
system-user token may publish but still receive Graph error `(#10)` on delete.
After manual deletion, reset/requeue the matching Instagram effect exactly once
and verify the newly persisted remote ID and final caption.

## Deployment verification

```bash
npm run typecheck
npm run build
npm run verify:public-episodes
npm run verify:summary-runtime-contract
npm run verify:summary-quality-contract
npm run verify:transcription-checkpoints
npm run verify:meta-connection
npm run verify:episode-publication-delivery
```
