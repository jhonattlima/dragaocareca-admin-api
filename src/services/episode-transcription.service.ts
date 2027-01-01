import { canAcquireWork, getRuntimeRole, startPeriodicWorker } from "../runtime/lifecycle";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { config } from "../config/env";
import { groqAudioRetryDelayMs, runGroqAudioRequest } from "./groq-audio-retry.service";
import { openTranscriptionCheckpoint, TranscriptionDeferredError } from "./transcription-checkpoint.service";
import { episodeRepository, type EpisodeRow } from "../database/repositories/episode.repository";
import {
  getEpisodeMediaDraftTranscriptPath,
  getEpisodeMediaDraftStatePath,
  getEpisodeMediaLegacyDraftTranscriptionStatePath,
  getEpisodeMediaStagingPath,
  findExistingEpisodeMediaPath,
  getEpisodeMediaFinalPath,
  getEpisodeMediaRelativePath,
} from "./episode-media-layout.service";
import { withEpisodeSourceMutationLock } from "./episode-source-mutation-lock.service";
import {
  abortDraftEpisodeSummary,
  queueDraftEpisodeSummary,
} from "./episode-summary.service";
import {
  createAiSummaryDraftState,
  createSuggestedTagsDraftState,
  createTranscriptDraftState,
  normalizeEpisodeDraftState,
  type EpisodeDraftState,
  type EpisodeDraftStepStatus,
} from "../schemas/episode-draft-state";
import {
  assertTranscriptTimestampQuality,
  formatTranscriptSegments,
  parseTranscriptTimestamps,
} from "./transcript-quality.service";

export type TrailerTranscriptionSegment = {
  startSeconds: number;
  endSeconds: number;
  text: string;
  wordTimings?: Array<{ startSeconds: number; endSeconds: number; text: string }>;
};

export const GROQ_TRAILER_TRANSCRIPT_CONTRACT = "groq-verbose-json-word-timestamps/trailer-ms-v2" as const;
const GROQ_TRAILER_TRANSCRIPTION_PROMPT = "Podcast brasileiro Dragão Careca. Nomes dos participantes: Troah, Bron, Galdrim e Tiamat. Escreva esses nomes exatamente assim. Use pontuação natural em português brasileiro e só use maiúscula no início de frases ou em nomes próprios.";

const canonicalizeTrailerParticipantNames = (text: string): string => text
  .replace(/(?<![\p{L}\p{N}_])(?:troar|troah)(?![\p{L}\p{N}_])/giu, "Troah")
  .replace(/(?<![\p{L}\p{N}_])(?:brown|bron)(?![\p{L}\p{N}_])/giu, "Bron")
  .replace(/(?<![\p{L}\p{N}_])galdrim(?![\p{L}\p{N}_])/giu, "Galdrim")
  .replace(/(?<![\p{L}\p{N}_])tiamat(?![\p{L}\p{N}_])/giu, "Tiamat");

const isTrailerParticipantName = (word: string): boolean =>
  /^(?:Troah|Bron|Galdrim|Tiamat)$/u.test(word.replace(/[^\p{L}\p{M}]/gu, ""));

const normalizeTrailerPhrasePunctuation = (text: string): string => text
  .replace(/\s+([,.;:!?])/gu, "$1")
  .replace(/([,;:!?])(?=[\p{L}\p{N}])/gu, "$1 ")
  .replace(/([!?])\1+/gu, "$1")
  .replace(/\s+/gu, " ")
  .trim();

const normalizeTrailerSentenceCase = (text: string, sentenceStart: boolean): string => {
  const sentenceNormalized = text.replace(/([.!?…]["'”’)}\]]*\s+)([\p{Ll}])/gu, (_match, boundary: string, letter: string) =>
    `${boundary}${letter.toLocaleUpperCase("pt-BR")}`);
  const firstWord = /^(\s*["'“‘([{¿¡]*)([\p{L}\p{M}][\p{L}\p{M}'’-]*)/u.exec(sentenceNormalized);
  if (!firstWord || isTrailerParticipantName(firstWord[2])) return sentenceNormalized;
  const letter = firstWord[2][0];
  const desired = sentenceStart ? letter.toLocaleUpperCase("pt-BR") : letter.toLocaleLowerCase("pt-BR");
  return `${firstWord[1]}${desired}${firstWord[2].slice(letter.length)}${sentenceNormalized.slice(firstWord[0].length)}`;
};

/** Correct known podcast names and segment-boundary casing without changing cue times or word count. */
export const normalizeTrailerTranscriptText = (transcript: string): string => {
  const sourceSegments = parseTranscriptTimestamps(transcript);
  if (!sourceSegments.length) return transcript;
  let sentenceStart = true;
  const normalized = sourceSegments.map((segment) => {
    const namesFixed = canonicalizeTrailerParticipantNames(segment.text);
    const punctuationFixed = normalizeTrailerPhrasePunctuation(namesFixed);
    const text = normalizeTrailerSentenceCase(punctuationFixed, sentenceStart);
    sentenceStart = /[.!?…]["'”’)}\]]*$/u.test(text.trim());
    return { start: segment.seconds, text };
  });
  return formatTranscriptSegments(normalized, 0, "milliseconds");
};

const execFileAsync = promisify(execFile);
const tempRoot = path.resolve(os.tmpdir(), "dragaocareca-episode-transcription");
const cloudChunkDurationSeconds = 300;
const activeDraftTranscriptions = new Set<number>();
const draftRetryDeadlines = new Map<number, number>();
let speechTail: Promise<void> = Promise.resolve();

const serializeSpeech = async <T>(task: () => Promise<T>): Promise<T> => {
  const previous = speechTail;
  let release!: () => void;
  speechTail = new Promise<void>((resolve) => { release = resolve; });
  await previous;
  try { return await task(); } finally { release(); }
};

type DraftTranscriptionStatus = EpisodeDraftStepStatus;

type GeminiFile = {
  name?: string;
  uri?: string;
  mimeType?: string;
  state?: string;
};

type GeminiResponse = {
  file?: GeminiFile;
  candidates?: Array<{
    finishReason?: string;
    content?: {
      parts?: Array<{ text?: string; thought?: boolean }>;
    };
  }>;
  error?: {
    message?: string;
  };
};

type GroqTranscriptionResponse = {
  text?: string;
  segments?: Array<{ start?: number; end?: number; text?: string }>;
  words?: Array<{ start?: number; end?: number; word?: string }>;
  error?: { message?: string };
};

export type EpisodeTranscriptionStatusSnapshot = {
  status: DraftTranscriptionStatus;
  transcriptFileName: string | null;
  transcriptUpdatedAt: string | null;
  transcriptStartedAt: string | null;
  progress: number | null;
  transcriptError: string | null;
  transcriptRetryAt: string | null;
  provider: string | null;
};

type TranscriptionTraceContext = { kind: "episode" | "trailer"; episodeId?: number };

const ensureTempRoot = (): void => {
  fs.mkdirSync(tempRoot, { recursive: true });
};

const transcriptFileName = (episodeId: number): string => getEpisodeMediaRelativePath(episodeId, "transcript");
const transcriptSummaryFileName = (episodeId: number): string => path.posix.join("episodes", String(episodeId), "summary.txt");
const buildAudioPath = async (episode: EpisodeRow): Promise<string> => {
  const resolved = await findExistingEpisodeMediaPath(episode.episodeId, "audio", episode.fileName ?? null);
  if (resolved) {
    return resolved;
  }

  return getEpisodeMediaFinalPath(episode.episodeId, "audio");
};
const buildTranscriptPath = (episodeId: number): string => getEpisodeMediaFinalPath(episodeId, "transcript");
const buildDraftTranscriptPath = (episodeId: number): string => getEpisodeMediaDraftTranscriptPath(episodeId);
const buildDraftStatePath = (episodeId: number): string => getEpisodeMediaDraftStatePath(episodeId);
const buildLegacyDraftStatePath = (episodeId: number): string => getEpisodeMediaLegacyDraftTranscriptionStatePath(episodeId);

const readDraftStateFromPath = (statePath: string, episodeId: number): EpisodeDraftState | null => {
  if (!fs.existsSync(statePath)) {
    return null;
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, "utf8")) as unknown;
    const normalized = normalizeEpisodeDraftState(parsed, episodeId);
    if (!normalized) {
      return null;
    }

    return {
      ...normalized,
      transcript: {
        ...normalized.transcript,
        fileName: normalized.transcript.fileName ?? transcriptFileName(episodeId),
      },
      aiSummary: {
        ...normalized.aiSummary,
        summaryFileName: normalized.aiSummary.summaryFileName ?? transcriptSummaryFileName(episodeId),
      },
    };
  } catch {
    return null;
  }
};

const readDraftState = (episodeId: number): EpisodeDraftState | null =>
  readDraftStateFromPath(buildDraftStatePath(episodeId), episodeId) ?? readDraftStateFromPath(buildLegacyDraftStatePath(episodeId), episodeId);

const writeDraftState = (episodeId: number, state: EpisodeDraftState): void => {
  fs.mkdirSync(path.dirname(buildDraftStatePath(episodeId)), { recursive: true });
  const temporary = `${buildDraftStatePath(episodeId)}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temporary, buildDraftStatePath(episodeId));
  } finally { fs.rmSync(temporary, { force: true }); }
};

const writeDraftStateAsync = async (episodeId: number, state: EpisodeDraftState): Promise<void> => {
  writeDraftState(episodeId, state);
};

const nextDraftState = (
  episodeId: number,
  status: DraftTranscriptionStatus,
  version?: number,
  error?: string | null
): EpisodeDraftState => {
  const current = readDraftState(episodeId);
  const nextVersion = version ?? (current?.version ?? 0) + 1;
  const now = new Date().toISOString();
  const transcript = current?.transcript ?? createTranscriptDraftState();

  return {
    episodeId,
    version: nextVersion,
    updatedAt: now,
    transcript: {
      ...transcript,
      status,
      version: nextVersion,
      updatedAt: now,
      startedAt: status === "processing" ? transcript.startedAt ?? now : status === "pending" ? null : transcript.startedAt ?? null,
      finishedAt: status === "done" ? now : status === "error" ? now : transcript.finishedAt ?? null,
      progress: status === "done" ? 100 : status === "processing" ? transcript.progress ?? 0 : null,
      promptVersion: transcript.promptVersion ?? null,
      fileName: transcriptFileName(episodeId),
      error: error ?? null,
      retryAt: null,
    },
    aiSummary: current?.aiSummary
      ? {
          ...current.aiSummary,
          summaryFileName: current.aiSummary.summaryFileName ?? transcriptSummaryFileName(episodeId),
        }
      : createAiSummaryDraftState({
          summaryFileName: transcriptSummaryFileName(episodeId),
        }),
    suggestedTags: current?.suggestedTags
      ? { ...current.suggestedTags, version: nextVersion, updatedAt: now }
      : createSuggestedTagsDraftState({ version: nextVersion, updatedAt: now }),
  };
};

const getCurrentDraftState = (episodeId: number): EpisodeDraftState | null => readDraftState(episodeId);

const isDraftStateCurrent = (episodeId: number, version: number): boolean => {
  const current = getCurrentDraftState(episodeId);
  return Boolean(current && current.version === version);
};

type TranscriptionProvider = "cloudflare" | "gemini" | "groq";
type CloudflareTranscriptionResponse = {
  success?: boolean;
  errors?: Array<{ message?: string }>;
  result?: {
    text?: string;
    segments?: Array<{
      start?: number;
      end?: number;
      text?: string;
      words?: Array<{ start?: number; end?: number; word?: string }>;
    }>;
  };
};

const getConfiguredTranscriptionProvider = (): TranscriptionProvider => {
  const provider = config.transcription.provider.trim().toLowerCase();
  return provider === "cloudflare" || provider === "gemini" || provider === "groq" ? provider : "cloudflare";
};

const getTranscriptionConfigurationError = (provider: TranscriptionProvider = getConfiguredTranscriptionProvider()): string | null => {
  if (!config.transcription.enabled) {
    return "Transcription is disabled";
  }

  if (provider === "gemini") {
    if (!config.summary.geminiApiKey.trim()) return "GEMINI_API_KEY is not configured";
    if (!config.transcription.geminiModel.trim()) return "EPISODE_TRANSCRIPTION_GEMINI_MODEL is not configured";
    return null;
  }

  if (provider === "groq") {
    if (!config.summary.groqApiKey.trim()) return "GROQ_API_KEY is not configured";
    if (!config.transcription.groqModel.trim()) return "EPISODE_TRANSCRIPTION_GROQ_MODEL is not configured";
    return null;
  }

  if (provider === "cloudflare") {
    if (!config.transcription.cloudflareAccountId.trim()) return "CLOUDFLARE_ACCOUNT_ID is not configured";
    if (!config.transcription.cloudflareApiToken.trim()) return "CLOUDFLARE_API_TOKEN is not configured";
    if (!config.transcription.cloudflareModel.trim()) return "EPISODE_TRANSCRIPTION_CLOUDFLARE_MODEL is not configured";
    return null;
  }

  if (!config.summary.groqApiKey.trim()) return "GROQ_API_KEY is not configured";
  if (!config.transcription.groqModel.trim()) return "EPISODE_TRANSCRIPTION_GROQ_MODEL is not configured";
  return null;
};

export const resolveReadyTranscriptionProvider = (
  configuredProvider: TranscriptionProvider,
  cloudflareReady: boolean,
  groqReady: boolean,
): TranscriptionProvider => {
  if (configuredProvider === "cloudflare" && !cloudflareReady && groqReady) return "groq";
  return configuredProvider;
};

const getReadyTranscriptionProvider = (): TranscriptionProvider => {
  const configuredProvider = getConfiguredTranscriptionProvider();
  const cloudflareReady = getTranscriptionConfigurationError("cloudflare") === null;
  const groqReady = getTranscriptionConfigurationError("groq") === null;
  const readyProvider = resolveReadyTranscriptionProvider(configuredProvider, cloudflareReady, groqReady);
  if (configuredProvider === "cloudflare" && readyProvider === "groq") {
    console.warn("[transcription] Cloudflare credentials are unavailable; using configured Groq fallback");
  }
  return readyProvider;
};

const normalizeTranscriptText = (raw: string): string => {
  const cleanedLines: string[] = [];

  for (const originalLine of raw.split(/\r?\n/)) {
    let line = originalLine.trim();
    if (!line) {
      if (cleanedLines[cleanedLines.length - 1] !== "") {
        cleanedLines.push("");
      }
      continue;
    }

    line = line
      .replace(/^\[[0-9:.]+\s*-->\s*[0-9:.]+\]\s*/i, "")
      .replace(/^\([0-9:.]+\)\s*/i, "")
      .replace(/^\[(?:music|silence|noise|applause|laughter|inaudible)\]\s*/i, "")
      .replace(/\s+/g, " ")
      .trim();

    if (!line) {
      continue;
    }

    if (/^(ffmpeg|whisper|whisper\.cpp|main|log):/i.test(line)) {
      continue;
    }

    if (cleanedLines[cleanedLines.length - 1] === line) {
      continue;
    }

    cleanedLines.push(line);
  }

  while (cleanedLines.length > 0 && cleanedLines[0] === "") {
    cleanedLines.shift();
  }

  while (cleanedLines.length > 0 && cleanedLines[cleanedLines.length - 1] === "") {
    cleanedLines.pop();
  }

  return cleanedLines.join("\n").trim();
};

const clampProgress = (value: number): number => Math.max(0, Math.min(100, Math.round(value)));

const readGeminiResponse = async (response: Response): Promise<GeminiResponse> => {
  const body = (await response.json().catch(() => ({}))) as GeminiResponse;
  if (!response.ok) {
    throw new Error(`Gemini request failed (${response.status}): ${body.error?.message ?? "unknown error"}`);
  }
  return body;
};

const transcribeAudioWithGemini = async (
  audioPath: string,
  onProgress?: (progress: number) => void
): Promise<string> => {
  if (!fs.existsSync(audioPath)) {
    throw new Error(`Audio file not found: ${path.basename(audioPath)}`);
  }

  const apiKey = config.summary.geminiApiKey.trim();
  const baseUrl = config.summary.geminiApiBaseUrl.replace(/\/+$/, "");
  const uploadBaseUrl = new URL(baseUrl).origin;
  const audioBytes = await fs.promises.readFile(audioPath);
  const mimeType = "audio/mpeg";
  let remoteFileName: string | null = null;

  try {
    onProgress?.(5);
    console.info(`[transcription] provider=gemini upload started audioBytes=${audioBytes.length}`);
    const uploadStart = await fetch(`${uploadBaseUrl}/upload/v1beta/files`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": apiKey,
        "x-goog-upload-protocol": "resumable",
        "x-goog-upload-command": "start",
        "x-goog-upload-header-content-length": String(audioBytes.length),
        "x-goog-upload-header-content-type": mimeType,
      },
      body: JSON.stringify({ file: { displayName: `episode-transcription-${Date.now()}.mp3` } }),
      signal: AbortSignal.timeout(config.transcription.timeoutMs),
    });
    const uploadUrl = uploadStart.headers.get("x-goog-upload-url");
    if (!uploadStart.ok || !uploadUrl) {
      throw new Error(`Gemini upload initialization failed (${uploadStart.status})`);
    }

    let uploaded = await readGeminiResponse(
      await fetch(uploadUrl, {
        method: "POST",
        headers: {
          "content-length": String(audioBytes.length),
          "x-goog-upload-command": "upload, finalize",
          "x-goog-upload-offset": "0",
        },
        body: audioBytes,
        signal: AbortSignal.timeout(config.transcription.timeoutMs),
      })
    );
    remoteFileName = uploaded.file?.name ?? null;
    onProgress?.(30);
    console.info(`[transcription] provider=gemini upload finalized state=${uploaded.file?.state ?? "unknown"}`);

    for (let attempt = 0; uploaded.file?.state === "PROCESSING" && attempt < 30; attempt += 1) {
      await new Promise<void>((resolve) => setTimeout(resolve, 2000));
      uploaded = await readGeminiResponse(
        await fetch(`${baseUrl}/${uploaded.file.name}`, {
          headers: { "x-goog-api-key": apiKey },
          signal: AbortSignal.timeout(config.transcription.timeoutMs),
        })
      );
      onProgress?.(clampProgress(30 + ((attempt + 1) / 30) * 25));
    }

    if (uploaded.file?.state && uploaded.file.state !== "ACTIVE") {
      throw new Error(`Gemini audio file is not active: ${uploaded.file.state}`);
    }
    if (!uploaded.file?.uri || !uploaded.file.mimeType) {
      throw new Error("Gemini upload did not return an audio file URI");
    }

    onProgress?.(60);
    console.info(`[transcription] provider=gemini generation started model=${config.transcription.geminiModel}`);
    const generated = await readGeminiResponse(
      await fetch(`${baseUrl}/models/${encodeURIComponent(config.transcription.geminiModel.trim())}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          contents: [{
            role: "user",
            parts: [
              {
                text:
                  `Transcreva integralmente o áudio em ${config.transcription.language === "pt" ? "pt-BR" : config.transcription.language}. ` +
                  "Preserve nomes próprios, interrupções relevantes e linguagem coloquial. Não resuma, não explique e não adicione título. " +
                  "Comece cada bloco de fala com um timestamp absoluto no formato M:SS (ou H:MM:SS), em ordem crescente, " +
                  "e crie blocos frequentes, sem deixar intervalos maiores que 120 segundos entre timestamps. Não invente timestamps.",
              },
              { fileData: { mimeType: uploaded.file.mimeType, fileUri: uploaded.file.uri } },
            ],
          }],
          generationConfig: {
            thinkingConfig: { thinkingLevel: config.transcription.geminiThinkingLevel.trim().toLowerCase() },
            maxOutputTokens: config.transcription.geminiMaxOutputTokens,
          },
        }),
        signal: AbortSignal.timeout(config.transcription.timeoutMs),
      })
    );
    const candidate = generated.candidates?.[0];
    const rawTranscript = candidate?.content?.parts
      ?.filter((part) => !part.thought)
      .map((part) => part.text ?? "")
      .join("")
      .trim();
    console.info(
      `[transcription] provider=gemini generation finished finishReason=${candidate?.finishReason ?? "unknown"} chars=${rawTranscript?.length ?? 0}`
    );
    const transcript = normalizeTranscriptText(rawTranscript ?? "");
    if (!transcript) {
      throw new Error("Gemini transcription completed without output");
    }

    const durationSeconds = await getAudioDurationSeconds(audioPath);
    assertTranscriptTimestampQuality(rawTranscript ?? "", durationSeconds);

    onProgress?.(95);
    return transcript;
  } finally {
    if (remoteFileName) {
      await fetch(`${baseUrl}/${remoteFileName}`, {
        method: "DELETE",
        headers: { "x-goog-api-key": apiKey },
        signal: AbortSignal.timeout(config.transcription.timeoutMs),
      }).catch(() => undefined);
      console.info("[transcription] provider=gemini temporary audio deleted");
    }
  }
};

const getAudioDurationSeconds = async (wavPath: string): Promise<number> => {
  const { stdout } = await execFileAsync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      wavPath,
    ],
    { maxBuffer: 4 * 1024 * 1024 }
  );

  const duration = Number.parseFloat(stdout.toString().trim());
  return Number.isFinite(duration) && duration > 0 ? duration : 0;
};

const runCloudTranscription = async (
  wavPath: string,
  provider: "cloudflare" | "groq",
  timestampOffsetSeconds = 0,
  inlineQuotaRetry = false,
  preserveTimestampPrecision = false,
  wordTimings?: Array<{ startSeconds: number; endSeconds: number; text: string }>,
): Promise<string> => {
  if (provider === "groq") {
    const audioBytes = await fs.promises.readFile(wavPath);
    const form = new FormData();
    form.append("file", new Blob([audioBytes], { type: "audio/wav" }), path.basename(wavPath));
    form.append("model", config.transcription.groqModel);
    form.append("language", config.transcription.language);
    form.append("response_format", "verbose_json");
    if (wordTimings) {
      form.append("prompt", GROQ_TRAILER_TRANSCRIPTION_PROMPT);
      form.append("timestamp_granularities[]", "word");
      form.append("timestamp_granularities[]", "segment");
    }
    form.append("temperature", "0");
    const request = () => fetch(`${config.summary.groqApiBaseUrl.replace(/\/+$/, "")}/audio/transcriptions`, {
      method: "POST",
      headers: { authorization: `Bearer ${config.summary.groqApiKey.trim()}` },
      body: form,
      signal: AbortSignal.timeout(config.transcription.timeoutMs),
    });
    const response = inlineQuotaRetry ? await runGroqAudioRequest(request) : await request();
    const body = (await response.json().catch(() => ({}))) as GroqTranscriptionResponse;
    if (response.status === 429) {
      const message = body.error?.message ?? "";
      const quota = message.match(/Limit\s+(\d+)\s*,\s*Used\s+(\d+)\s*,\s*Requested\s+(\d+)/i);
      const limit = quota ? Number(quota[1]) : 0;
      const used = quota ? Number(quota[2]) : 0;
      const requested = quota ? Number(quota[3]) : 0;
      const isAudioQuota = /seconds of audio per hour|audio seconds per hour|\bASPH\b/i.test(message);
      const remainingAudioSeconds = Math.max(0, limit - used);
      // Split only when Groq reports some usable quota left. If the hour is
      // exhausted, preserve Retry-After and defer without probing smaller chunks.
      const canSplitAudioQuota = isAudioQuota && remainingAudioSeconds > 0 && requested > remainingAudioSeconds;
      throw new TranscriptionDeferredError(Date.now() + groqAudioRetryDelayMs(response, message), canSplitAudioQuota);
    }
    if (!response.ok) throw new Error(`Groq transcription failed (${response.status}): ${body.error?.message ?? "unknown error"}`);
    console.info(`[transcription] provider=groq chunk=${path.basename(wavPath)} chars=${body.text?.length ?? 0}`);
    if (wordTimings && body.words?.length) {
      wordTimings.push(...body.words.flatMap((word) => {
        const startSeconds = Number(word.start) + timestampOffsetSeconds;
        const endSeconds = Number(word.end) + timestampOffsetSeconds;
        const text = word.word?.trim() ?? "";
        return Number.isFinite(startSeconds) && Number.isFinite(endSeconds) && endSeconds > startSeconds && text
          ? [{ startSeconds, endSeconds, text }]
          : [];
      }));
    }
    if (body.segments?.length) {
      return formatTranscriptSegments(
        body.segments.map((segment) => ({ start: segment.start ?? 0, text: segment.text ?? "" })),
        timestampOffsetSeconds,
        preserveTimestampPrecision ? "milliseconds" : "seconds",
      );
    }
    return body.text ?? "";
  }
  if (provider === "cloudflare") {
    const audioBytes = await fs.promises.readFile(wavPath);
    const model = config.transcription.cloudflareModel.trim();
    if (!/^@[a-z0-9-]+\/[a-z0-9-]+\/[a-z0-9._-]+$/iu.test(model)) {
      throw new Error("EPISODE_TRANSCRIPTION_CLOUDFLARE_MODEL is not a valid Cloudflare model ID");
    }
    const [namespace, owner, modelName] = model.split("/");
    const modelPath = `${namespace}/${encodeURIComponent(owner)}/${encodeURIComponent(modelName)}`;
    const response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(config.transcription.cloudflareAccountId.trim())}/ai/run/${modelPath}`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${config.transcription.cloudflareApiToken.trim()}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          audio: audioBytes.toString("base64"),
          task: "transcribe",
          language: config.transcription.language,
          beam_size: 5,
          initial_prompt: "Podcast brasileiro Dragão Careca. Nomes próprios recorrentes: Galdrim, Bron, Troah e Tiamat.",
        }),
        signal: AbortSignal.timeout(Math.min(config.transcription.timeoutMs, 5 * 60 * 1000)),
      },
    );
    const body = (await response.json().catch(() => ({}))) as CloudflareTranscriptionResponse;
    const errorMessage = body.errors?.map((error) => error.message).filter(Boolean).join("; ") || "unknown error";
    if (!response.ok || body.success === false) {
      throw new Error(`Cloudflare transcription failed (${response.status}): ${errorMessage}`);
    }
    const result = body.result;
    const text = result?.text?.trim() ?? "";
    if (!text) throw new Error("Cloudflare transcription completed without output");
    const segments = result?.segments ?? [];
    if (wordTimings) {
      wordTimings.push(...segments.flatMap((segment) => (segment.words ?? []).flatMap((word) => {
        const startSeconds = Number(word.start) + timestampOffsetSeconds;
        const endSeconds = Number(word.end) + timestampOffsetSeconds;
        const wordText = word.word?.trim() ?? "";
        return Number.isFinite(startSeconds) && Number.isFinite(endSeconds) && endSeconds > startSeconds && wordText
          ? [{ startSeconds, endSeconds, text: wordText }]
          : [];
      })));
    }
    console.info(`[transcription] provider=cloudflare model=${config.transcription.cloudflareModel} chunk=${path.basename(wavPath)} chars=${text.length}`);
    if (segments.length) {
      return formatTranscriptSegments(
        segments.map((segment) => ({ start: segment.start ?? 0, text: segment.text ?? "" })),
        timestampOffsetSeconds,
        preserveTimestampPrecision ? "milliseconds" : "seconds",
      );
    }
    return text;
  }
  throw new Error(`Unsupported transcription provider: ${provider}`);
};

export const transcribeAudioWithCloudProvider = async (
  audioPath: string,
  provider: "cloudflare" | "groq",
  onProgress?: (progress: number) => void,
  isCurrent: () => boolean = () => true,
  inlineQuotaRetry = false,
  preserveTimestampPrecision = false,
  wordTimings?: Array<{ startSeconds: number; endSeconds: number; text: string }>,
  trace: TranscriptionTraceContext = { kind: "episode" },
): Promise<string> => {
  ensureTempRoot();
  const workingDir = fs.mkdtempSync(path.join(tempRoot, `${provider}-episode-`));
  const durationSeconds = await getAudioDurationSeconds(audioPath).catch(() => 0);
  const totalChunks = Math.max(1, Math.ceil((durationSeconds || cloudChunkDurationSeconds) / cloudChunkDurationSeconds));
  const chunkTexts: string[] = [];
  const minimumAdaptiveChunkSeconds = 15;

  try {
    const checkpoint = preserveTimestampPrecision ? null : await openTranscriptionCheckpoint({
      root: path.join(path.dirname(config.media.trailerCandidatesRoot), "transcription-checkpoints"),
      audioPath,
      // Trailer transcripts retain millisecond cue starts; isolate them from
      // episode checkpoints that intentionally keep their human-readable
      // whole-second timestamp format.
      model: `${provider === "cloudflare" ? config.transcription.cloudflareModel : config.transcription.groqModel}:${preserveTimestampPrecision ? "trailer-ms-v1" : "episode-sec-v1"}`,
      language: config.transcription.language,
      chunkSeconds: cloudChunkDurationSeconds,
    });
    checkpoint?.assertReady();

    const splitWavChunk = async (input: {
      sourcePath: string;
      chunkIndex: number;
      depth: number;
      chunkSeconds: number;
      label: "adaptive" | "resume";
    }): Promise<{ leftPath: string; rightPath: string; leftSeconds: number; rightSeconds: number }> => {
      const leftSeconds = Math.floor((input.chunkSeconds / 2) * 1000) / 1000;
      const rightSeconds = Math.round((input.chunkSeconds - leftSeconds) * 1000) / 1000;
      if (leftSeconds < minimumAdaptiveChunkSeconds || rightSeconds < minimumAdaptiveChunkSeconds) {
        throw new Error("Transcription chunk is too small to split safely");
      }
      const stem = `chunk_${input.chunkIndex}_depth_${input.depth}_${input.label}`;
      const leftPath = path.join(workingDir, `${stem}_left.wav`);
      const rightPath = path.join(workingDir, `${stem}_right.wav`);
      for (const [outputPath, startSeconds, partSeconds] of [
        [leftPath, 0, leftSeconds],
        [rightPath, leftSeconds, rightSeconds],
      ] as const) {
        await execFileAsync("ffmpeg", [
          "-y", "-ss", String(startSeconds), "-i", input.sourcePath, "-t", String(partSeconds),
          "-ac", "1", "-ar", "16000", "-vn", "-f", "wav", outputPath,
        ], { maxBuffer: 20 * 1024 * 1024 });
      }
      return { leftPath, rightPath, leftSeconds, rightSeconds };
    };

    const transcribeChunk = async (input: {
      audioPath: string;
      chunkIndex: number;
      absoluteStartSeconds: number;
      chunkSeconds: number;
      depth: number;
    }): Promise<string> => {
      if (!isCurrent()) throw new Error("Transcription canceled or superseded");
      const startMs = Math.max(0, Math.round(input.absoluteStartSeconds * 1000));
      const endMs = Math.max(startMs + 1, Math.round((input.absoluteStartSeconds + input.chunkSeconds) * 1000));
      const cachedPart = input.depth > 0 ? checkpoint?.getPart(input.chunkIndex, startMs, endMs) : undefined;
      if (cachedPart) return cachedPart;

      let text: string;
      const requestStartedAt = Date.now();
      try {
        text = normalizeTranscriptText(await runCloudTranscription(
          input.audioPath,
          provider,
          input.absoluteStartSeconds,
          inlineQuotaRetry,
          preserveTimestampPrecision,
          wordTimings,
        ));
        console.info(`[transcription] chunk complete kind=${trace.kind} episode=${trace.episodeId ?? "unknown"} provider=${provider} index=${input.chunkIndex + 1} depth=${input.depth} audioSeconds=${input.chunkSeconds.toFixed(3)} elapsedMs=${Date.now() - requestStartedAt} result=ok`);
      } catch (error) {
        const result = error instanceof TranscriptionDeferredError ? "quota_wait" : "failed";
        console.info(`[transcription] chunk complete kind=${trace.kind} episode=${trace.episodeId ?? "unknown"} provider=${provider} index=${input.chunkIndex + 1} depth=${input.depth} audioSeconds=${input.chunkSeconds.toFixed(3)} elapsedMs=${Date.now() - requestStartedAt} result=${result}`);
        const canSplit = checkpoint
          && error instanceof TranscriptionDeferredError
          && error.canSplitAudioQuota
          && input.chunkSeconds > minimumAdaptiveChunkSeconds * 2
          && input.depth < 6;
        if (!canSplit) throw error;

        const split = await splitWavChunk({
          sourcePath: input.audioPath,
          chunkIndex: input.chunkIndex,
          depth: input.depth + 1,
          chunkSeconds: input.chunkSeconds,
          label: "adaptive",
        });

        const leftText = await transcribeChunk({
          audioPath: split.leftPath,
          chunkIndex: input.chunkIndex,
          absoluteStartSeconds: input.absoluteStartSeconds,
          chunkSeconds: split.leftSeconds,
          depth: input.depth + 1,
        });
        const rightText = await transcribeChunk({
          audioPath: split.rightPath,
          chunkIndex: input.chunkIndex,
          absoluteStartSeconds: input.absoluteStartSeconds + split.leftSeconds,
          chunkSeconds: split.rightSeconds,
          depth: input.depth + 1,
        });
        text = normalizeTranscriptText(`${leftText}\n${rightText}`);
      }

      if (input.depth > 0) await checkpoint?.savePart(input.chunkIndex, startMs, endMs, text);
      return text;
    };

    for (let index = 0; index < totalChunks; index += 1) {
      if (!isCurrent()) throw new Error("Transcription canceled or superseded");
      const cached = checkpoint?.getChunk(index);
      if (cached) {
        chunkTexts.push(cached);
        onProgress?.(clampProgress(((index + 1) / totalChunks) * 100));
        continue;
      }
      const chunkPath = path.join(workingDir, `chunk_${String(index + 1).padStart(4, "0")}.wav`);
      const chunkStart = index * cloudChunkDurationSeconds;
      const remainingSeconds = durationSeconds > 0 ? Math.max(durationSeconds - chunkStart, 0) : cloudChunkDurationSeconds;
      const chunkSeconds = Math.max(1, Math.min(cloudChunkDurationSeconds, remainingSeconds));
      await execFileAsync("ffmpeg", [
        "-y", "-ss", String(chunkStart), "-i", audioPath, "-t", String(chunkSeconds),
        "-ac", "1", "-ar", "16000", "-vn", "-f", "wav", chunkPath,
      ], { maxBuffer: 20 * 1024 * 1024 });

      let text: string;
      try {
        if (checkpoint?.hasParts(index) && chunkSeconds > minimumAdaptiveChunkSeconds * 2) {
          const split = await splitWavChunk({
            sourcePath: chunkPath,
            chunkIndex: index,
            depth: 1,
            chunkSeconds,
            label: "resume",
          });
          const leftText = await transcribeChunk({
            audioPath: split.leftPath,
            chunkIndex: index,
            absoluteStartSeconds: chunkStart,
            chunkSeconds: split.leftSeconds,
            depth: 1,
          });
          const rightText = await transcribeChunk({
            audioPath: split.rightPath,
            chunkIndex: index,
            absoluteStartSeconds: chunkStart + split.leftSeconds,
            chunkSeconds: split.rightSeconds,
            depth: 1,
          });
          text = normalizeTranscriptText(`${leftText}\n${rightText}`);
        } else {
          text = await transcribeChunk({
            audioPath: chunkPath,
            chunkIndex: index,
            absoluteStartSeconds: chunkStart,
            chunkSeconds,
            depth: 0,
          });
        }
      } catch (error) {
        if (error instanceof TranscriptionDeferredError) {
          if (!checkpoint) throw error;
          throw await checkpoint.defer(error.retryAt - Date.now());
        }
        throw error;
      }
      assertTranscriptTimestampQuality(
        formatTranscriptSegments(parseTranscriptTimestamps(text).map((segment) => ({
          start: segment.seconds - chunkStart, text: segment.text,
        })), 0, preserveTimestampPrecision ? "milliseconds" : "seconds"),
        durationSeconds > 0 ? Math.min(cloudChunkDurationSeconds, remainingSeconds) : 0,
      );
      await checkpoint?.assertSourceUnchanged();
      await checkpoint?.saveChunk(index, text);
      chunkTexts.push(text);
      await fs.promises.rm(chunkPath, { force: true });
      onProgress?.(clampProgress(((index + 1) / totalChunks) * 100));
    }
    const transcript = normalizeTranscriptText(chunkTexts.join("\n\n"));
    if (!transcript) throw new Error(`${provider} transcription completed without output`);
    await checkpoint?.assertSourceUnchanged();
    assertTranscriptTimestampQuality(transcript, durationSeconds);
    return transcript;
  } finally {
    await fs.promises.rm(workingDir, { recursive: true, force: true }).catch(() => undefined);
  }
};

const transcribeAudio = async (
  audioPath: string,
  onProgress?: (progress: number) => void,
  provider: TranscriptionProvider = getReadyTranscriptionProvider(),
  onProvider?: (provider: TranscriptionProvider) => void,
  isCurrent: () => boolean = () => true,
  trace: TranscriptionTraceContext = { kind: "episode" },
): Promise<string> => serializeSpeech(() => transcribeAudioExclusive(audioPath, onProgress, provider, onProvider, isCurrent, trace));

const transcribeAudioExclusive = async (
  audioPath: string,
  onProgress: ((progress: number) => void) | undefined,
  provider: TranscriptionProvider,
  onProvider: ((provider: TranscriptionProvider) => void) | undefined,
  isCurrent: () => boolean,
  trace: TranscriptionTraceContext,
): Promise<string> => {
  if (!isCurrent()) throw new Error("Transcription canceled or superseded");
  if (provider === "gemini") {
    try {
      return await transcribeAudioWithGemini(audioPath, onProgress);
    } catch (geminiError) {
      const geminiMessage = geminiError instanceof Error ? geminiError.message : String(geminiError);
      console.warn(`[transcription] provider=gemini failed; fallback=groq error=${geminiMessage}`);
      const groqConfigurationError = getTranscriptionConfigurationError("groq");
      if (groqConfigurationError) {
        throw new Error(`Gemini transcription failed: ${geminiMessage}; Groq fallback unavailable: ${groqConfigurationError}`);
      }
      onProvider?.("groq");
      onProgress?.(0);
      try {
        return await transcribeAudioWithCloudProvider(audioPath, "groq", onProgress, isCurrent, false, false, undefined, trace);
      } catch (groqError) {
        if (groqError instanceof TranscriptionDeferredError) throw groqError;
        const groqMessage = groqError instanceof Error ? groqError.message : String(groqError);
        throw new Error(`Gemini transcription failed: ${geminiMessage}; Groq transcription failed: ${groqMessage}`);
      }
    }
  }

  if (provider === "cloudflare") {
    try {
      return await transcribeAudioWithCloudProvider(audioPath, "cloudflare", onProgress, isCurrent, false, false, undefined, trace);
    } catch (cloudflareError) {
      const cloudflareMessage = cloudflareError instanceof Error ? cloudflareError.message : String(cloudflareError);
      console.warn(`[transcription] provider=cloudflare failed; fallback=groq error=${cloudflareMessage}`);
      const groqConfigurationError = getTranscriptionConfigurationError("groq");
      if (groqConfigurationError) {
        throw new Error(`Cloudflare transcription failed: ${cloudflareMessage}; Groq fallback unavailable: ${groqConfigurationError}`);
      }
      onProvider?.("groq");
      onProgress?.(0);
      try {
        return await transcribeAudioWithCloudProvider(audioPath, "groq", onProgress, isCurrent, false, false, undefined, trace);
      } catch (groqError) {
        if (groqError instanceof TranscriptionDeferredError) throw groqError;
        const groqMessage = groqError instanceof Error ? groqError.message : String(groqError);
        throw new Error(`Cloudflare transcription failed: ${cloudflareMessage}; Groq transcription failed: ${groqMessage}`);
      }
    }
  }

  return transcribeAudioWithCloudProvider(audioPath, provider, onProgress, isCurrent, false, false, undefined, trace);
};

/** Transcribes an already-resolved immutable media snapshot without touching episode state. */
export const transcribeTrailerAudioSnapshot = async (
  audioPath: string,
  onProgress?: (progress: number) => void,
  requestedProvider: "gemini" | "groq" = "groq",
): Promise<{ text: string; provider: TranscriptionProvider; modelId: string; contractVersion: string; segments: TrailerTranscriptionSegment[] }> => {
  const configurationError = getTranscriptionConfigurationError(requestedProvider);
  if (configurationError) throw new Error(configurationError);
  if (requestedProvider === "groq") {
    const wordTimings: Array<{ startSeconds: number; endSeconds: number; text: string }> = [];
    const rawText = await serializeSpeech(() => transcribeAudioWithCloudProvider(audioPath, "groq", onProgress, undefined, true, true, wordTimings, { kind: "trailer" }));
    const text = normalizeTrailerTranscriptText(rawText);
    for (const word of wordTimings) word.text = canonicalizeTrailerParticipantNames(word.text);
    return {
      text,
      provider: "groq",
      modelId: config.transcription.groqModel,
      contractVersion: GROQ_TRAILER_TRANSCRIPT_CONTRACT,
      segments: await buildTrailerTranscriptionSegments(text, audioPath, wordTimings),
    };
  }
  let provider: TranscriptionProvider = requestedProvider;
  const text = await transcribeAudio(audioPath, onProgress, requestedProvider, (activeProvider) => {
    provider = activeProvider;
  }, undefined, { kind: "trailer" });
  const normalizedText = normalizeTrailerTranscriptText(text);
  return {
    text: normalizedText,
    provider,
    modelId: config.transcription.geminiModel,
    contractVersion: "gemini-timestamped-text/trailer-ms-v1",
    segments: await buildTrailerTranscriptionSegments(normalizedText, audioPath),
  };
};

/**
 * Convert the timestamped verbose provider response already persisted in the
 * transcript into renderer cues. This intentionally does not re-run speech
 * recognition or invoke the retired local alignment service.
 */
export const normalizeTrailerTranscriptionSegments = (
  transcript: string,
  duration = 0,
): TrailerTranscriptionSegment[] => {
  const parsedTimestamps = parseTranscriptTimestamps(transcript)
    .filter((segment) => Number.isFinite(segment.seconds) && segment.text.trim())
    .map((segment, index) => ({ ...segment, index }))
    .sort((a, b) => a.seconds - b.seconds || a.index - b.index);
  const timestamps: Array<{ seconds: number; text: string }> = [];
  for (const segment of parsedTimestamps) {
    const previous = timestamps[timestamps.length - 1];
    if (previous && previous.seconds === segment.seconds) {
      // Groq can emit multiple phrase segments at the same timestamp. Combine
      // them so a duplicate start cannot create overlapping subtitle events,
      // while preserving every recognized word.
      previous.text = `${previous.text} ${segment.text.trim()}`.trim();
    } else {
      timestamps.push({ seconds: segment.seconds, text: segment.text.trim() });
    }
  }
  if (!timestamps.length) return [];
  return timestamps.map((segment, index) => {
    const nextStart = timestamps[index + 1]?.seconds ?? duration;
    const inferredEnd = nextStart > segment.seconds
      ? nextStart
      : segment.seconds + 0.8;
    const safeEnd = duration > 0 ? Math.min(duration, inferredEnd) : inferredEnd;
    return {
      startSeconds: Math.max(0, segment.seconds),
      // Keep malformed/out-of-range provider text visible to the caller. The
      // worker's quality gate rejects it for captioning; silently dropping the
      // cue here would lose recognized words from the private transcript.
      endSeconds: safeEnd > segment.seconds ? safeEnd : segment.seconds + 0.8,
      text: segment.text.trim(),
    };
  });
};

const normalizeWordForTimingMatch = (word: string): string => word
  .normalize("NFD")
  .replace(/\p{M}/gu, "")
  .toLocaleLowerCase()
  .replace(/[^\p{L}\p{N}]/gu, "");

/** Reuse exact Groq word timings and interpolate only words changed by an operator. */
export const alignTrailerWordTimingsToEditedPhrase = (
  editedPhrase: TrailerTranscriptionSegment,
  sourcePhrase: TrailerTranscriptionSegment,
): TrailerTranscriptionSegment => {
  const sourceTimings = sourcePhrase.wordTimings ?? [];
  const editedWords = editedPhrase.text.split(/\s+/u).filter(Boolean);
  const sourceWords = sourcePhrase.text.split(/\s+/u).filter(Boolean);
  if (!sourceTimings.length || !editedWords.length || sourceWords.length !== sourceTimings.length || editedWords.length > 200 || sourceWords.length > 200) {
    return editedPhrase;
  }

  const rows = editedWords.length + 1;
  const columns = sourceWords.length + 1;
  const lcs = Array.from({ length: rows }, () => Array<number>(columns).fill(0));
  for (let edited = editedWords.length - 1; edited >= 0; edited -= 1) {
    for (let source = sourceWords.length - 1; source >= 0; source -= 1) {
      lcs[edited][source] = normalizeWordForTimingMatch(editedWords[edited]) === normalizeWordForTimingMatch(sourceWords[source])
        ? 1 + lcs[edited + 1][source + 1]
        : Math.max(lcs[edited + 1][source], lcs[edited][source + 1]);
    }
  }

  const matched = new Map<number, number>();
  let editedIndex = 0;
  let sourceIndex = 0;
  while (editedIndex < editedWords.length && sourceIndex < sourceWords.length) {
    if (normalizeWordForTimingMatch(editedWords[editedIndex]) === normalizeWordForTimingMatch(sourceWords[sourceIndex])) {
      matched.set(editedIndex, sourceIndex);
      editedIndex += 1;
      sourceIndex += 1;
    } else if (lcs[editedIndex + 1][sourceIndex] >= lcs[editedIndex][sourceIndex + 1]) {
      editedIndex += 1;
    } else {
      sourceIndex += 1;
    }
  }

  const timings: Array<{ startSeconds: number; endSeconds: number; text: string } | undefined> = Array(editedWords.length).fill(undefined);
  for (const [edited, source] of matched) timings[edited] = { ...sourceTimings[source], text: editedWords[edited] };
  let cursor = 0;
  while (cursor < editedWords.length) {
    if (timings[cursor]) { cursor += 1; continue; }
    const first = cursor;
    while (cursor < editedWords.length && !timings[cursor]) cursor += 1;
    const after = cursor;
    const previous = timings[first - 1];
    const next = timings[after];
    const lower = previous?.endSeconds ?? editedPhrase.startSeconds;
    const upper = next?.startSeconds ?? editedPhrase.endSeconds;
    const intervalEnd = upper > lower ? upper : lower + Math.max(0.04, (editedPhrase.endSeconds - editedPhrase.startSeconds) * 0.08);
    const count = after - first;
    const slice = (intervalEnd - lower) / count;
    for (let index = first; index < after; index += 1) {
      const startSeconds = lower + slice * (index - first);
      const endSeconds = lower + slice * (index - first + 1);
      timings[index] = { startSeconds, endSeconds, text: editedWords[index] };
    }
  }
  return { ...editedPhrase, wordTimings: timings as Array<{ startSeconds: number; endSeconds: number; text: string }> };
};

const buildTrailerTranscriptionSegments = async (
  transcript: string,
  audioPath: string,
  wordTimings: Array<{ startSeconds: number; endSeconds: number; text: string }> = [],
): Promise<TrailerTranscriptionSegment[]> => {
  const phrases = normalizeTrailerTranscriptionSegments(transcript, await getAudioDurationSeconds(audioPath).catch(() => 0));
  if (!wordTimings.length) return phrases;
  let cursor = 0;
  return phrases.map((phrase) => {
    const phraseWords = phrase.text.split(/\s+/u).filter(Boolean);
    const matched: typeof wordTimings = [];
    for (const token of phraseWords) {
      const normalized = token.toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
      let match = -1;
      for (let index = cursor; index < Math.min(wordTimings.length, cursor + 8); index += 1) {
        const candidate = wordTimings[index].text.toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
        if (candidate === normalized) { match = index; break; }
      }
      if (match < 0) continue;
      matched.push(wordTimings[match]);
      cursor = match + 1;
    }
    return { ...phrase, ...(matched.length === phraseWords.length ? { wordTimings: matched } : {}) };
  });
};

const transcribeEpisode = async (episode: EpisodeRow): Promise<string> => {
  const audioPath = await buildAudioPath(episode);
  const transcript = await transcribeAudio(audioPath, undefined, undefined, undefined, undefined, { kind: "episode", episodeId: episode.episodeId });
  const transcriptPath = buildTranscriptPath(episode.episodeId);
  await withEpisodeSourceMutationLock(episode.episodeId, async () => {
    fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
    fs.writeFileSync(transcriptPath, `${transcript}\n`, "utf8");
  });
  return transcriptPath;
};

const transcribeDraftEpisode = async (episodeId: number, version: number, provider: TranscriptionProvider): Promise<void> => {
  if (activeDraftTranscriptions.has(episodeId)) return;
  activeDraftTranscriptions.add(episodeId);
  try { await transcribeDraftEpisodeExclusive(episodeId, version, provider); }
  finally {
    activeDraftTranscriptions.delete(episodeId);
    if (getCurrentDraftState(episodeId)?.transcript.status !== "pending") draftRetryDeadlines.delete(episodeId);
  }
};

const transcribeDraftEpisodeExclusive = async (episodeId: number, version: number, provider: TranscriptionProvider): Promise<void> => {
  const stagedAudioPath = getEpisodeMediaStagingPath(episodeId, "audio");
  const audioPath = fs.existsSync(stagedAudioPath)
    ? stagedAudioPath
    : await findExistingEpisodeMediaPath(episodeId, "audio");
  if (!audioPath) {
    console.info(`[transcription] draft episode=${episodeId} version=${version} audio not found`);
    return;
  }

  if (!isDraftStateCurrent(episodeId, version)) {
    console.info(`[transcription] draft episode=${episodeId} version=${version} aborted before start`);
    return;
  }

  const startedAt = Date.now();
  console.info(`[transcription] started episode=${episodeId} version=${version} at=${new Date().toISOString()}`);

  const processingState = nextDraftState(episodeId, "processing", version);
  processingState.transcript.provider = provider;
  writeDraftState(episodeId, processingState);
  let activeProvider = provider;

  try {
    const transcript = await transcribeAudio(audioPath, (progress) => {
      if (!isDraftStateCurrent(episodeId, version)) {
        return;
      }

      const progressState = nextDraftState(episodeId, "processing", version);
      progressState.transcript.provider = activeProvider;
      writeDraftState(episodeId, {
        ...progressState,
        transcript: {
          ...progressState.transcript,
          progress,
        },
      });
    }, provider, (nextProvider) => {
      if (!isDraftStateCurrent(episodeId, version)) {
        return;
      }

      activeProvider = nextProvider;
      const providerState = nextDraftState(episodeId, "processing", version);
      providerState.transcript.provider = nextProvider;
      providerState.transcript.progress = 0;
      writeDraftState(episodeId, providerState);
    }, () => isDraftStateCurrent(episodeId, version), { kind: "episode", episodeId });

    if (!isDraftStateCurrent(episodeId, version)) {
      return;
    }

    const episodeExists = Boolean(episodeRepository.findByEpisodeId(episodeId));
    const transcriptPath = episodeExists ? buildTranscriptPath(episodeId) : buildDraftTranscriptPath(episodeId);
    await withEpisodeSourceMutationLock(episodeId, async () => {
      if (!isDraftStateCurrent(episodeId, version)) return;
      fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
      fs.writeFileSync(transcriptPath, `${transcript}\n`, "utf8");
    });
    if (!isDraftStateCurrent(episodeId, version)) return;

    const doneState = nextDraftState(episodeId, "done", version);
    doneState.transcript.provider = activeProvider;
    await writeDraftStateAsync(episodeId, {
      ...doneState,
      transcript: {
        ...doneState.transcript,
        progress: 100,
      },
    });
    console.info(
      `[transcription] finished episode=${episodeId} version=${version} durationMs=${Date.now() - startedAt} at=${new Date().toISOString()}`
    );

    if (episodeExists) {
      episodeRepository.markTranscriptionDone(episodeId, getEpisodeMediaRelativePath(episodeId, "transcript"));
    }

    await queueDraftEpisodeSummary(episodeId);
  } catch (error) {
    if (isDraftStateCurrent(episodeId, version)) {
      if (error instanceof TranscriptionDeferredError) {
        draftRetryDeadlines.set(episodeId, error.retryAt);
        const waiting = nextDraftState(episodeId, "pending", version, error.message);
        waiting.transcript.provider = activeProvider;
        waiting.transcript.progress = getCurrentDraftState(episodeId)?.transcript.progress ?? 0;
        waiting.transcript.retryAt = new Date(error.retryAt).toISOString();
        await writeDraftStateAsync(episodeId, waiting);
        console.info(`[transcription] waiting episode=${episodeId} retryAt=${new Date(error.retryAt).toISOString()}`);
        return;
      }
      const message = error instanceof Error ? error.message : "Unknown transcription error";
      const errorState = nextDraftState(episodeId, "error", version, message);
      errorState.transcript.provider = activeProvider;
      await writeDraftStateAsync(episodeId, {
        ...errorState,
        transcript: {
          ...errorState.transcript,
          progress: null,
        },
      });
      if (episodeRepository.findByEpisodeId(episodeId)) {
        episodeRepository.markTranscriptionError(episodeId, message);
      }
      console.warn(
        `[transcription] failed episode=${episodeId} version=${version} durationMs=${Date.now() - startedAt} at=${new Date().toISOString()} error=${message}`
      );
    }
  }
};

const isTranscriptionReady = (): boolean => getTranscriptionConfigurationError(getReadyTranscriptionProvider()) === null;

export const queueEpisodeTranscription = async (
  episodeId: number
): Promise<{ queued: boolean; alreadyQueued: boolean }> => {
  const episode = episodeRepository.findByEpisodeId(episodeId);
  if (!episode) {
    return { queued: false, alreadyQueued: false };
  }

  if (!isTranscriptionReady()) {
    return { queued: false, alreadyQueued: false };
  }

  if (episode.transcriptStatus === "pending" || episode.transcriptStatus === "processing") {
    return { queued: false, alreadyQueued: true };
  }

  episodeRepository.queueTranscription(episodeId);
  return { queued: true, alreadyQueued: false };
};

export const queueDraftEpisodeTranscription = async (
  episodeId: number,
  provider: TranscriptionProvider = getReadyTranscriptionProvider()
): Promise<{ queued: boolean; version: number; status: DraftTranscriptionStatus; progress: number | null; error?: string | null }> => {
  const configurationError = getTranscriptionConfigurationError(provider);
  if (configurationError) {
    const current = getCurrentDraftState(episodeId);
    const next = nextDraftState(episodeId, "error", (current?.version ?? 0) + 1, configurationError);
    writeDraftState(episodeId, next);
    return {
      queued: false,
      version: next.version,
      status: next.transcript.status,
      progress: next.transcript.progress ?? null,
      error: next.transcript.error,
    };
  }

  const current = getCurrentDraftState(episodeId);
  const next = nextDraftState(episodeId, "pending", (current?.version ?? 0) + 1);
  next.transcript.provider = provider;
  writeDraftState(episodeId, next);
  console.info(`[transcription] queued episode=${episodeId} version=${next.version} at=${new Date().toISOString()}`);

  if (!getRuntimeRole()) void transcribeDraftEpisode(episodeId, next.version, provider);

  return {
    queued: true,
    version: next.version,
    status: next.transcript.status,
    progress: next.transcript.progress ?? null,
    error: next.transcript.error,
  };
};

export const abortDraftEpisodeTranscription = async (episodeId: number): Promise<void> => {
  const current = getCurrentDraftState(episodeId);
  const next = nextDraftState(episodeId, "idle", (current?.version ?? 0) + 1);
  next.transcript.progress = null;
  writeDraftState(episodeId, next);
  console.info(`[transcription] draft aborted episode=${episodeId} version=${next.version}`);
  await fs.promises.rm(buildDraftTranscriptPath(episodeId), { force: true }).catch(() => undefined);
};

const syncDraftEpisodeTranscriptionExclusive = async (episodeId: number): Promise<{
  status: DraftTranscriptionStatus;
  transcriptFileName: string | null;
  transcriptStartedAt: string | null;
  progress: number | null;
}> => {
  const current = getCurrentDraftState(episodeId);
  if (!current) {
    return { status: "idle", transcriptFileName: null, transcriptStartedAt: null, progress: null };
  }

  const draftTranscriptPath = buildDraftTranscriptPath(episodeId);
  const finalTranscriptPath = buildTranscriptPath(episodeId);
  const transcriptFileName = getEpisodeMediaRelativePath(episodeId, "transcript");

  if (current.transcript.status === "done" && fs.existsSync(draftTranscriptPath)) {
    fs.mkdirSync(path.dirname(finalTranscriptPath), { recursive: true });
    fs.copyFileSync(draftTranscriptPath, finalTranscriptPath);
    await fs.promises.rm(draftTranscriptPath, { force: true }).catch(() => undefined);
    return {
      status: "done",
      transcriptFileName,
      transcriptStartedAt: current.transcript.startedAt ?? null,
      progress: 100,
    };
  }

  return {
    status: current.transcript.status,
    transcriptFileName: current.transcript.status === "done" ? transcriptFileName : null,
    transcriptStartedAt: current.transcript.startedAt ?? null,
    progress: current.transcript.progress ?? (current.transcript.status === "done" ? 100 : null),
  };
};

export const syncDraftEpisodeTranscription = async (episodeId: number): Promise<{
  status: DraftTranscriptionStatus;
  transcriptFileName: string | null;
  transcriptStartedAt: string | null;
  progress: number | null;
}> => withEpisodeSourceMutationLock(episodeId, () => syncDraftEpisodeTranscriptionExclusive(episodeId));

export const getEpisodeTranscriptionStatus = (episodeId: number): EpisodeTranscriptionStatusSnapshot => {
  const episode = episodeRepository.findByEpisodeId(episodeId);
  const draft = getCurrentDraftState(episodeId);

  if (draft && draft.transcript.status !== "idle") {
    return {
      status: draft.transcript.status,
      transcriptFileName: draft.transcript.status === "done" ? getEpisodeMediaRelativePath(episodeId, "transcript") : null,
      transcriptUpdatedAt: draft.transcript.updatedAt,
      transcriptStartedAt: draft.transcript.startedAt ?? null,
      progress: draft.transcript.progress ?? (draft.transcript.status === "done" ? 100 : null),
      transcriptError: draft.transcript.error ?? null,
      transcriptRetryAt: draft.transcript.retryAt ?? null,
      provider: draft.transcript.provider ?? null,
    };
  }

  if (episode) {
    return {
      status: episode.transcriptStatus ?? "idle",
      transcriptFileName: episode.transcriptFileName ?? null,
      transcriptUpdatedAt: episode.transcriptUpdatedAt ?? null,
      transcriptStartedAt: null,
      progress: episode.transcriptStatus === "done" ? 100 : null,
      transcriptError: episode.transcriptError ?? null,
      transcriptRetryAt: null,
      provider: draft?.transcript.provider ?? null,
    };
  }

  if (!draft) {
    return {
      status: "idle",
      transcriptFileName: null,
      transcriptUpdatedAt: null,
      transcriptStartedAt: null,
      progress: null,
      transcriptError: null,
      transcriptRetryAt: null,
      provider: null,
    };
  }

  return {
    status: draft.transcript.status,
    transcriptFileName: draft.transcript.status === "done" ? getEpisodeMediaRelativePath(episodeId, "transcript") : null,
    transcriptUpdatedAt: draft.transcript.updatedAt,
    transcriptStartedAt: draft.transcript.startedAt ?? null,
    progress: draft.transcript.progress ?? (draft.transcript.status === "done" ? 100 : null),
    transcriptError: draft.transcript.error ?? null,
    transcriptRetryAt: draft.transcript.retryAt ?? null,
    provider: draft.transcript.provider ?? null,
  };
};

export const deliverEpisodeTranscription = async (
  episodeId: number
): Promise<{ delivered: boolean; alreadyDone: boolean }> => {
  const episode = episodeRepository.findByEpisodeId(episodeId);
  if (!episode) {
    return { delivered: false, alreadyDone: false };
  }

  if (episode.transcriptStatus === "done") {
    return { delivered: false, alreadyDone: true };
  }

  if (episode.transcriptStatus !== "pending") {
    return { delivered: false, alreadyDone: false };
  }

  const draft = getCurrentDraftState(episodeId);
  if (activeDraftTranscriptions.has(episodeId) || draft?.transcript.status === "pending" || draft?.transcript.status === "processing") {
    return { delivered: false, alreadyDone: false };
  }

  try {
    episodeRepository.markTranscriptionProcessing(episodeId);
    const transcriptPath = await transcribeEpisode(episode);
    episodeRepository.markTranscriptionDone(episodeId, path.basename(transcriptPath));
    await queueDraftEpisodeSummary(episodeId);
    return { delivered: true, alreadyDone: false };
  } catch (error) {
    if (error instanceof TranscriptionDeferredError) {
      episodeRepository.queueTranscription(episodeId);
      console.info(`[transcription] legacy waiting episode=${episodeId} retryAt=${new Date(error.retryAt).toISOString()}`);
      return { delivered: false, alreadyDone: false };
    }
    episodeRepository.markTranscriptionError(episodeId, error instanceof Error ? error.message : "Unknown transcription error");
    throw error;
  }
};

export const processPendingEpisodeTranscriptions = async (): Promise<{
  processed: number;
  delivered: number;
  failed: number;
}> => {
  const pending = episodeRepository.getPendingTranscriptions();
  let delivered = 0;
  let failed = 0;

  for (const episode of pending) {
    if (!canAcquireWork()) break;
    try {
      const result = await deliverEpisodeTranscription(episode.episodeId);
      if (result.delivered) {
        delivered += 1;
      }
    } catch {
      failed += 1;
    }
  }

  return {
    processed: pending.length,
    delivered,
    failed,
  };
};

export const clearEpisodeTranscription = async (episodeId: number): Promise<void> => {
  const episode = episodeRepository.findByEpisodeId(episodeId);
  if (!episode) {
    return;
  }

  const transcriptPath = await findExistingEpisodeMediaPath(episodeId, "transcript", episode.transcriptFileName ?? null);
  if (transcriptPath) {
    await fs.promises.rm(transcriptPath, { force: true }).catch(() => undefined);
  }
  await abortDraftEpisodeSummary(episodeId);
  const current = getCurrentDraftState(episodeId);
  if (current) {
    await writeDraftStateAsync(episodeId, {
      ...current,
      version: (current.version ?? 0) + 1,
      updatedAt: new Date().toISOString(),
      transcript: {
        ...current.transcript,
        status: "idle",
        version: (current.version ?? 0) + 1,
        updatedAt: new Date().toISOString(),
        startedAt: null,
        finishedAt: null,
        progress: null,
        error: null,
        fileName: null,
      },
    });
  }
  episodeRepository.clearTranscription(episodeId);
};

export const startEpisodeTranscriptionWorker = async (): Promise<() => Promise<void>> => {
  const configurationError = getTranscriptionConfigurationError();
  if (configurationError) {
    console.log(`Episode transcription worker disabled because transcription settings are incomplete: ${configurationError}`);
    return async () => undefined;
  }

  let activeRun: Promise<void> | null = null;

  // Only startup may recover rows left processing by a previous process.
  for (const episode of episodeRepository.listAll()) {
    if (episode.transcriptStatus === "processing" && !activeDraftTranscriptions.has(episode.episodeId)) {
      episodeRepository.queueTranscription(episode.episodeId);
    }
  }

  const recoverDrafts = async (): Promise<void> => {
    const entries = await fs.promises.readdir(config.media.episodesStagingDir, { withFileTypes: true })
      .catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return []; throw error; });
    for (const entry of entries) {
      if (!canAcquireWork()) break;
      if (!entry.isDirectory() || !/^\d+$/.test(entry.name)) continue;
      const episodeId = Number(entry.name);
      if (!Number.isSafeInteger(episodeId) || activeDraftTranscriptions.has(episodeId)) continue;
      const state = getCurrentDraftState(episodeId);
      if (!state || (state.transcript.status !== "pending" && state.transcript.status !== "processing")) continue;
      if ((draftRetryDeadlines.get(episodeId) ?? 0) > Date.now()) continue;
      draftRetryDeadlines.delete(episodeId);
      await transcribeDraftEpisode(episodeId, state.version, (state.transcript.provider ?? getConfiguredTranscriptionProvider()) as TranscriptionProvider);
    }
  };

  const runOnce = async (): Promise<void> => {
    if (activeRun) {
      return activeRun;
    }

    activeRun = (async () => {
      await recoverDrafts();
      if (!canAcquireWork()) return;
      const result = await processPendingEpisodeTranscriptions();
      if (result.processed > 0) {
        console.log(
          `Episode transcription worker processed ${result.processed} pending episode(s); delivered=${result.delivered}; failed=${result.failed}`
        );
      }
    })().finally(() => {
      activeRun = null;
    });

    return activeRun;
  };

  return startPeriodicWorker("episode-transcription", Math.min(config.transcription.pollIntervalMs, 30_000), runOnce, { backgroundInitialRun: true });
};
