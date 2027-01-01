import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

const main = async (): Promise<void> => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dc-cloudflare-transcription-"));
  const source = path.join(root, "source.mp3");
  const fallbackSource = path.join(root, "fallback-source.mp3");
  process.env.NODE_ENV = "development";
  process.env.DISABLE_BACKGROUND_WORKERS = "true";
  process.env.RUNTIME_ROLE = "";
  process.env.EPISODE_TRANSCRIPTION_ENABLED = "true";
  process.env.EPISODE_TRANSCRIPTION_PROVIDER = "cloudflare";
  process.env.EPISODE_TRANSCRIPTION_CLOUDFLARE_MODEL = "@cf/openai/whisper-large-v3-turbo";
  process.env.CLOUDFLARE_ACCOUNT_ID = "offline-account";
  process.env.CLOUDFLARE_API_TOKEN = "offline-token";
  process.env.EPISODE_TRANSCRIPTION_GROQ_MODEL = "offline-whisper";
  process.env.GROQ_API_KEY = "offline-groq-token";
  process.env.EPISODE_SUMMARY_ENABLED = "false";
  process.env.EPISODE_TRANSCRIPTION_LANGUAGE = "pt";
  process.env.MEDIA_STORAGE_ROOT = path.join(root, "media");
  process.env.TRAILER_CANDIDATES_ROOT = path.join(root, "generated", "trailer-candidates");
  process.env.SQLITE_PATH = path.join(root, "fixture.sqlite");
  process.env.FEED_BASE_LINK = "https://example.test";
  process.env.FEED_AUDIO_BASE = "https://example.test/media/episodes/";
  process.env.FEED_IMAGE_BASE = "https://example.test/media/images/";
  process.env.FEED_TITLE = "Fixture";
  process.env.FEED_DESCRIPTION = "Fixture";
  process.env.FEED_SITE = "https://example.test";
  const originalFetch = globalThis.fetch;
  let cloudflareRequests = 0;
  let groqRequests = 0;

  try {
    await run("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=16000",
      "-t", "301", "-codec:a", "libmp3lame", "-b:a", "64k", source,
    ]);
    await run("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=660:sample_rate=16000",
      "-t", "301", "-codec:a", "libmp3lame", "-b:a", "64k", fallbackSource,
    ]);
    const media = await import("../services/episode-media-layout.service.js");
    const transcription = await import("../services/episode-transcription.service.js");
    assert.equal(
      transcription.resolveReadyTranscriptionProvider("cloudflare", false, true),
      "groq",
      "When Cloudflare credentials are missing, configured Groq should remain ready as the fallback",
    );
    assert.equal(
      transcription.resolveReadyTranscriptionProvider("cloudflare", false, false),
      "cloudflare",
      "When neither provider is configured, retain Cloudflare so the job reports its configuration error",
    );
    const makeCloudflareSegments = (textPrefix: string, duration: number) => {
      const starts = duration > 120 ? [0, 100, 200] : [0];
      return starts.map((start, index) => ({ start, end: Math.min(start + 20, duration), text: `${textPrefix} ${index + 1}.` }));
    };

    globalThis.fetch = async (input, init) => {
      const url = String(input);
      assert.match(url, /\/accounts\/offline-account\/ai\/run\/@cf\/openai\/whisper-large-v3-turbo$/u);
      assert.equal(init?.method, "POST");
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer offline-token");
      cloudflareRequests += 1;
      const request = JSON.parse(String(init?.body)) as { audio?: string; task?: string; language?: string };
      assert.ok(request.audio && Buffer.from(request.audio, "base64").byteLength > 0);
      assert.equal(request.task, "transcribe");
      assert.equal(request.language, "pt");
      const chunkDuration = cloudflareRequests === 1 ? 300 : 1;
      return Response.json({
        success: true,
        result: {
          text: "Cloudflare fixture transcript.",
          segments: makeCloudflareSegments("Cloudflare fixture transcript", chunkDuration),
        },
      });
    };

    const successId = 991101;
    const successAudio = media.getEpisodeMediaStagingPath(successId, "audio");
    await fs.mkdir(path.dirname(successAudio), { recursive: true });
    await fs.copyFile(source, successAudio);
    const queued = await transcription.queueDraftEpisodeTranscription(successId, "cloudflare");
    assert.equal(queued.queued, true);
    let successStatus = transcription.getEpisodeTranscriptionStatus(successId);
    const successDeadline = Date.now() + 10_000;
    while (successStatus.status !== "done" && successStatus.status !== "error" && Date.now() < successDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      successStatus = transcription.getEpisodeTranscriptionStatus(successId);
    }
    assert.equal(successStatus.status, "done", successStatus.transcriptError ?? "Cloudflare episode transcription should finish");
    assert.equal(successStatus.provider, "cloudflare");
    const successfulTranscript = await fs.readFile(media.getEpisodeMediaDraftTranscriptPath(successId), "utf8");
    assert.match(successfulTranscript, /5:00 Cloudflare fixture transcript 1\./u, "Later Cloudflare chunks must receive the correct absolute timestamp offset");
    assert.equal(cloudflareRequests, 2, "A 301-second episode must be sent in two durable chunks");

    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("/ai/run/")) {
        assert.equal(init?.method, "POST");
        cloudflareRequests += 1;
        return Response.json({ success: false, errors: [{ message: "offline Cloudflare failure" }] }, { status: 503 });
      }
      assert.match(url, /\/audio\/transcriptions$/u);
      groqRequests += 1;
      const segments = makeCloudflareSegments("Groq fallback transcript", groqRequests === 1 ? 300 : 1);
      return Response.json({
        text: segments.map((segment) => segment.text).join(" "),
        segments,
      });
    };

    const fallbackId = 991102;
    const fallbackAudio = media.getEpisodeMediaStagingPath(fallbackId, "audio");
    await fs.mkdir(path.dirname(fallbackAudio), { recursive: true });
    await fs.copyFile(fallbackSource, fallbackAudio);
    const fallbackQueued = await transcription.queueDraftEpisodeTranscription(fallbackId, "cloudflare");
    assert.equal(fallbackQueued.queued, true);
    let fallbackStatus = transcription.getEpisodeTranscriptionStatus(fallbackId);
    const fallbackDeadline = Date.now() + 10_000;
    while (fallbackStatus.status !== "done" && fallbackStatus.status !== "error" && Date.now() < fallbackDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      fallbackStatus = transcription.getEpisodeTranscriptionStatus(fallbackId);
    }
    assert.equal(fallbackStatus.status, "done", fallbackStatus.transcriptError ?? "Groq fallback should finish");
    assert.equal(fallbackStatus.provider, "groq", "The draft must report the actual fallback provider");
    assert.equal(groqRequests, 2, "Groq should resume through its own two-chunk checkpoint after Cloudflare fails");

    console.log("Cloudflare episode transcription passed: provider request, durable chunk timestamp offsets, and Groq fallback provider status.");
  } finally {
    globalThis.fetch = originalFetch;
    await fs.rm(root, { recursive: true, force: true });
  }
};

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
