// Build once before this runner. Each verifier gets a disposable DB/media/temp root.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const groups = {
  runtime: ["runtime-lifecycle", "runtime-separation", "runtime-queues"],
  catalog: ["public-episodes", "feed-guid-stability", "episode-artifact-downloads", "episode-audio-contract", "episode-audio-tags", "trailer-video-upload-config", "trailer-video-persistence", "trailer-video-artifact", "trailer-video-upload-lifecycle"],
  editorial: ["summary-runtime-contract", "summary-quality-contract", "transcript-quality", "transcription-checkpoints", "cloudflare-episode-transcription", "groq-audio-retry", "episode-hashtag-authoring", "trailer-render-profile", "trailer-caption-quality", "trailer-candidate-captions", "trailer-candidate-lifecycle", "trailer-candidate-approval", "trailer-candidate-review", "trailer-candidate-release"],
  publication: ["episode-promotion", "episode-publication-contract", "episode-publication-delivery", "meta-connection", "youtube-trailer-job-lifecycle", "youtube-trailer-publication", "spotify-episode-resolution", "trailer-destination-replacement"],
  guild: ["guild-foundation", "guild-import", "guild-auth", "guild-auth-http", "guild-games", "guild-member-tools", "guild-health", "guild-manual-quests", "guild-events", "guild-tavern", "guild-consolidation", "guild-notifications"],
};
const selected = process.argv[2] ?? "all";
if (selected !== "all" && !groups[selected]) throw new Error("Unknown verification group");
const root = path.resolve(__dirname, "..");
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/(TOKEN|SECRET|PASSWORD|API_KEY|CLIENT_ID|CLIENT_SECRET|SP_DC|SP_KEY|AUTHORIZATION|PRIVATE_KEY)/i.test(key)));
if ([".env", ".env.dev", ".env.production"].some((name) => fs.existsSync(path.join(root, name)))) {
  throw new Error("Use a clean checkout without runtime env files for offline CI verification");
}
const logDir = path.join(root, ".ci-logs");
fs.mkdirSync(logDir, { recursive: true });
let failed = false;
for (const [group, names] of Object.entries(groups)) {
  if (selected !== "all" && selected !== group) continue;
  for (const name of names) {
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "dc-ci-"));
    const denial = path.join(fixture, "network-denials");
    const env = {
      ...cleanEnv, NODE_ENV: "development", RUNTIME_ROLE: "", SQLITE_RESET: "false",
      SQLITE_PATH: path.join(fixture, "fixture.sqlite"), MEDIA_STORAGE_ROOT: path.join(fixture, "media"),
      MEDIA_BACKUP_ROOT: path.join(fixture, "backups"), GUILD_STORAGE_ROOT: path.join(fixture, "guild"),
      FEED_BASE_LINK: "https://example.test", FEED_AUDIO_BASE: "https://example.test/media/episodes/", FEED_IMAGE_BASE: "https://example.test/media/images/",
      FEED_TITLE: "Fixture", FEED_DESCRIPTION: "Fixture", FEED_SITE: "https://example.test",
      GOOGLE_CLIENT_ID: "offline-google-client", JWT_SECRET: "offline-jwt-fixture-secret-not-for-production",
      SPOTIFY_EPISODE_CLIENT_ID: "offline", SPOTIFY_EPISODE_CLIENT_SECRET: "offline", SPOTIFY_EPISODE_SHOW_ID: "offline",
      GUILD_ALLOWED_ORIGINS: "https://guilda-v2.76.13.229.58.nip.io", DISABLE_BACKGROUND_WORKERS: "true",
      OFFLINE_NETWORK_LOG: denial,
      NODE_OPTIONS: `--require=${JSON.stringify(path.join(root, "scripts/offline-network.cjs"))}`,
    };
    if (name === "trailer-video-upload-lifecycle") env.EPISODE_TRAILER_VIDEO_MAX_BYTES = "1024";
    const args = [path.join(root, "dist/scripts", `verify-${name}.js`)];
    if (["trailer-candidate-approval", "trailer-candidate-review", "trailer-candidate-captions", "trailer-destination-replacement", "meta-connection", "episode-publication-contract", "episode-publication-delivery"].includes(name)) args.push("--fake-only");
    if (name === "episode-promotion") args.push("--all", "--fake-only");
    if (name === "trailer-caption-quality") args.push("--fixtures-only");
    const result = spawnSync(process.execPath, args, { cwd: root, env, encoding: "utf8", timeout: 180000, maxBuffer: 16 * 1024 * 1024 });
    const log = `${result.stdout ?? ""}\n${result.stderr ?? ""}\n${result.error ?? ""}`;
    fs.writeFileSync(path.join(logDir, `${name}.log`), log);
    // Verifiers must inject their fakes before any attempted live provider transport.
    const blocked = fs.existsSync(denial);
    console.log(`${group}/${name}: ${result.status === 0 && !blocked ? "PASS" : "FAIL"}`);
    // This root was created above; never delete a caller-supplied path.
    fs.rmSync(fixture, { recursive: true, force: true });
    if (result.status !== 0 || blocked) {
      console.error(log);
      if (blocked) console.error("Live network was attempted; verifier is not offline.");
      failed = true;
    }
  }
}
process.exitCode = failed ? 1 : 0;
