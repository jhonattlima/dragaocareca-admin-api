import { canAcquireWork, getRuntimeRole } from "../runtime/lifecycle";
import fs from "node:fs";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { config } from "../config/env";
import {
  findExistingEpisodeMediaPath,
  getEpisodeMediaDraftStatePath,
  getEpisodeMediaDraftSummaryPath,
  getEpisodeMediaLegacyDraftTranscriptionStatePath,
  getEpisodeMediaRelativePath,
  getEpisodeMediaSummaryPath,
  getEpisodeMediaSummaryRelativePath,
} from "./episode-media-layout.service";
import {
  createAiSummaryDraftState,
  createEpisodeDraftState,
  createSuggestedTagsDraftState,
  createTranscriptDraftState,
  normalizeEpisodeDraftState,
  type EpisodeDraftState,
  type EpisodeDraftStepStatus,
  type TranscriptDraftState,
} from "../schemas/episode-draft-state";
import { createEpisodeHashtagAuthoringService, type HashtagAuthoringOutcome } from "./episode-hashtag-authoring.service";
import { formatTranscriptEvidenceSources, normalizeTranscriptEvidenceText, resolveTranscriptEvidenceQuote, sampleTranscriptEvidenceSources, type TranscriptEvidenceSource } from "./transcript-evidence.service";
import { fetchGeminiWithAvailabilityRetry } from "./gemini-request.service";
import { GroqRateLimitError, groqRetryAfterMs, runGroqRateLimited } from "./groq-rate-limiter.service";

const execFileAsync = promisify(execFile);

type SummaryRuntimeConfig = Omit<typeof config.summary, "groqApiKey" | "groqModel" | "groqApiBaseUrl" | "primaryProvider"> & {
  groqApiKey?: string;
  groqModel?: string;
  groqApiBaseUrl?: string;
  primaryProvider?: string;
};

type SummaryRuntimeRequest = {
  command: string;
  args: string[];
  timeoutMs: number;
};

type SummaryRuntimeAdapter = {
  execute(request: SummaryRuntimeRequest): Promise<string>;
};

type EpisodeSummaryRequestPayload = {
  episodeId: number;
  promptVersion: string;
  contextSize: number;
  maxTokens: number;
  prompt: string;
  transcript: string;
};

type GeminiGenerateContentResponse = {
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

type EpisodeSummaryServiceDeps = {
  summaryConfig?: SummaryRuntimeConfig;
  runtime?: SummaryRuntimeAdapter;
  now?: () => string;
  hashtagAuthoring?: HashtagAuthoringService;
};

export type EpisodeDraftSummaryStatusSnapshot = {
  status: EpisodeDraftStepStatus;
  summaryFileName: string | null;
  summaryUpdatedAt: string | null;
  summaryStartedAt: string | null;
  progress: number | null;
  error: string | null;
  version: number | null;
  promptVersion: string | null;
  provider: string | null;
  suggestedTags: SuggestedTagsSnapshot;
};

export type EpisodeDraftSummarySnapshot = EpisodeDraftSummaryStatusSnapshot & {
  summaryText: string | null;
};

export type SuggestedTagsSnapshot = {
  status: EpisodeDraftState["suggestedTags"]["status"];
  version: number;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  retryAt: string | null;
  errorCategory: EpisodeDraftState["suggestedTags"]["errorCategory"];
  promptVersion: string | null;
  provider: string | null;
  candidates: EpisodeDraftState["suggestedTags"]["candidates"];
  suggestions: EpisodeDraftState["suggestedTags"]["suggestions"];
};

type HashtagAuthoringService = ReturnType<typeof createEpisodeHashtagAuthoringService>;

const tagAuthoringExecutionTail: { tail: Promise<void> } = { tail: Promise.resolve() };
const tagAuthoringTimers = new Map<number, ReturnType<typeof setTimeout>>();
const tagRetryDelay = (attemptCount: number): number => {
  const delays = config.youtube.hashtagAuthoring.retryDelaysMs;
  return delays[Math.min(Math.max(attemptCount - 1, 0), delays.length - 1)];
};

const tempRoot = path.resolve(os.tmpdir(), "dragaocareca-episode-summary");

const defaultNow = (): string => new Date().toISOString();

const defaultSummaryRuntime: SummaryRuntimeAdapter = {
  async execute(request: SummaryRuntimeRequest): Promise<string> {
    const { stdout, stderr } = await execFileAsync(request.command, request.args, {
      maxBuffer: 20 * 1024 * 1024,
      timeout: request.timeoutMs,
    });

    // llama.cpp versions do not consistently write generated text to stdout.
    // Keep both streams so the parser can select the final JSON response.
    return `${stdout.toString()}\n${stderr.toString()}`;
  },
};

const ensureTempRoot = (): void => {
  fs.mkdirSync(tempRoot, { recursive: true });
};

const buildDraftStatePath = (episodeId: number): string => getEpisodeMediaDraftStatePath(episodeId);
const buildLegacyDraftStatePath = (episodeId: number): string => getEpisodeMediaLegacyDraftTranscriptionStatePath(episodeId);
const buildDraftSummaryPath = (episodeId: number): string => getEpisodeMediaDraftSummaryPath(episodeId);
const buildFinalSummaryPath = (episodeId: number): string => getEpisodeMediaSummaryPath(episodeId);
const buildSummaryFileName = (episodeId: number): string => getEpisodeMediaSummaryRelativePath(episodeId);
const buildTranscriptFileName = (episodeId: number): string => getEpisodeMediaRelativePath(episodeId, "transcript");

const createRuntimeError = (message: string): Error => new Error(message);

const writeTextAtomic = async (filePath: string, contents: string): Promise<void> => {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
  await fs.promises.writeFile(tempPath, contents, "utf8");
  await fs.promises.rename(tempPath, filePath);
};

const writeJsonAtomic = async (filePath: string, value: unknown): Promise<void> => {
  await writeTextAtomic(filePath, `${JSON.stringify(value, null, 2)}\n`);
};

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
        fileName: normalized.transcript.fileName ?? buildTranscriptFileName(episodeId),
      },
      aiSummary: {
        ...normalized.aiSummary,
        fileName: normalized.aiSummary.fileName ?? buildSummaryFileName(episodeId),
        summaryFileName: normalized.aiSummary.summaryFileName ?? buildSummaryFileName(episodeId),
      },
    };
  } catch {
    return null;
  }
};

const readDraftState = (episodeId: number): EpisodeDraftState | null =>
  readDraftStateFromPath(buildDraftStatePath(episodeId), episodeId) ?? readDraftStateFromPath(buildLegacyDraftStatePath(episodeId), episodeId);

const writeDraftState = async (episodeId: number, state: EpisodeDraftState): Promise<void> => {
  await writeJsonAtomic(buildDraftStatePath(episodeId), state);
};

const nextEpisodeVersion = (current: EpisodeDraftState | null): number => (current?.version ?? 0) + 1;

const normalizeSummaryDraftText = (raw: string): string => {
  let text = raw.trim();
  if (!text) {
    return "";
  }

  // --output from llama-cli stores the whole exchange. Only the final assistant
  // section is candidate content; the User section contains our prompt.
  const assistantSections = [...text.matchAll(/(?:^|\n)Assistant:\s*([\s\S]*?)(?=(?:\nUser:|\nAssistant:|$))/gi)];
  const finalAssistantSection = assistantSections.at(-1)?.[1]?.trim();
  if (finalAssistantSection) {
    text = finalAssistantSection;
  }

  const fencedMatch = text.match(/^```(?:json|text)?\s*([\s\S]*?)\s*```$/i);
  if (fencedMatch?.[1]) {
    text = fencedMatch[1].trim();
  }

  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed === "string") {
      text = parsed;
    } else if (parsed && typeof parsed === "object") {
      const record = parsed as Record<string, unknown>;
      if (typeof record.summary === "string") {
        text = record.summary;
      } else if (typeof record.text === "string") {
        text = record.text;
      }
    }
  } catch {
    const jsonSummaryMatches = [...text.matchAll(/\{\s*"summary"\s*:\s*"([\s\S]*?)"\s*\}/g)];
    const lastJsonSummary = jsonSummaryMatches.at(-1)?.[1];
    if (lastJsonSummary) {
      try {
        text = JSON.parse(`"${lastJsonSummary}"`) as string;
      } catch {
        // Some llama-cli builds emit literal newlines inside the JSON string.
        // Preserve that content instead of discarding an otherwise usable draft.
        text = lastJsonSummary
          .replace(/\\n/g, "\n")
          .replace(/\\"/g, "\"")
          .replace(/\\\\/g, "\\");
      }
    }

    const summaryMatch = text.match(/^summary\s*[:=]\s*(.+)$/i);
    if (summaryMatch?.[1]) {
      text = summaryMatch[1].trim();
    }
  }

  const lines = text
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim());
  const normalizedLines: string[] = [];

  for (const line of lines) {
    if (!line) {
      if (normalizedLines.length > 0 && normalizedLines.at(-1) !== "") {
        normalizedLines.push("");
      }
      continue;
    }
    normalizedLines.push(line);
  }

  while (normalizedLines.at(-1) === "") {
    normalizedLines.pop();
  }

  let normalizedText = normalizedLines.join("\n").trim();
  const quotePairs: ReadonlyArray<readonly [string, string]> = [
    ['"', '"'],
    ["'", "'"],
    ["“", "”"],
    ["‘", "’"],
  ];
  for (const [openingQuote, closingQuote] of quotePairs) {
    if (normalizedText.startsWith(openingQuote) && normalizedText.endsWith(closingQuote)) {
      normalizedText = normalizedText.slice(openingQuote.length, normalizedText.length - closingQuote.length).trim();
      break;
    }
  }
  return normalizedText;
};

const countSentences = (summary: string): number => {
  const matches = summary.match(/[.!?](?:["')\]]+)?(?=\s|$)/g);
  return matches?.length ?? 0;
};

const getEditorialSummaryBody = (summary: string): string =>
  summary.split(/(?:^|\n)[^\n]*Destaques(?:\s+do episódio)?\s*:\s*(?:\n|$)/i)[0]?.trim() ?? summary;

const countHighlightItems = (summary: string): number =>
  (summary.match(/^(?:-|•)\s+\S.+$/gm) ?? []).length;

const hasHighlightsSection = (summary: string): boolean =>
  /(?:^|\n)[^\n]*Destaques(?:\s+do episódio)?\s*:\s*(?:\n|$)/i.test(summary);

const capHighlightItems = (summary: string): { summary: string; removedItems: number } => {
  const lines = summary.split("\n");
  const headerIndex = lines.findIndex((line) => /Destaques(?:\s+do episódio)?\s*:/i.test(line));
  if (headerIndex < 0) {
    return { summary, removedItems: 0 };
  }

  let highlightCount = 0;
  let sectionStarted = false;
  let sectionEnded = false;
  let removedItems = 0;
  const cappedLines = lines.filter((line, index) => {
    if (index <= headerIndex) return true;
    if (!sectionEnded && /^(?:-|•)\s+\S.+$/.test(line)) {
      sectionStarted = true;
      highlightCount += 1;
      if (highlightCount > 5) {
        removedItems += 1;
        return false;
      }
      return true;
    }

    // The closing line is optional, but only contiguous bullet lines belong to
    // Destaques. Never remove bullets from another part of the description.
    if (sectionStarted && line.trim()) {
      sectionEnded = true;
    }
    return true;
  });

  return { summary: cappedLines.join("\n"), removedItems };
};

const validateSummaryDraft = (summary: string): void => {
  const sentenceCount = countSentences(getEditorialSummaryBody(summary));
  if (summary.length < 550 || summary.length > 1500) {
    throw createRuntimeError(
      `summary draft must be between 550 and 1500 characters (received ${summary.length} characters across ${sentenceCount} sentences)`
    );
  }

  if (sentenceCount < 3 || sentenceCount > 8) {
    throw createRuntimeError(`summary draft must contain 3-8 sentences (received ${sentenceCount})`);
  }

  const highlightItems = countHighlightItems(summary);
  if (!hasHighlightsSection(summary) || highlightItems < 3 || highlightItems > 5) {
    throw createRuntimeError(`summary draft must contain a Destaques section with 3-5 items (received ${highlightItems})`);
  }
};

const logSummaryCandidate = (episodeId: number, version: number, attempt: "initial" | "repair", raw: string, summary: string): void => {
  console.info(
    `[summary] candidate episode=${episodeId} version=${version} attempt=${attempt} rawChars=${raw.length} summaryChars=${summary.length} sentences=${countSentences(summary)} highlights=${countHighlightItems(summary)} preview=${JSON.stringify(summary.slice(0, 180))}`
  );
};

const sampleTranscript = (transcript: string, maxCharacters: number): string => {
  if (transcript.length <= maxCharacters) return transcript;
  const segmentCount = 6;
  const segmentLength = Math.floor(maxCharacters / segmentCount) - 80;
  const step = Math.floor((transcript.length - segmentLength) / (segmentCount - 1));
  return Array.from({ length: segmentCount }, (_, index) => {
    const start = Math.min(index * step, transcript.length - segmentLength);
    return `[trecho ${index + 1}/${segmentCount}]\n${transcript.slice(start, start + segmentLength)}`;
  }).join("\n\n");
};

const parseSummaryEvidenceNotes = (raw: string): Array<{ claim: string; sourceIds: string[] }> => {
  let text = raw.trim();
  const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/iu);
  if (fenced?.[1]) text = fenced[1].trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw createRuntimeError("summary evidence response is not valid JSON");
  }
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const record = parsed as Record<string, unknown>;
    if (typeof record.summary === "string") {
      try {
        parsed = JSON.parse(record.summary) as unknown;
      } catch {
        throw createRuntimeError("summary evidence summary field is not a valid notes payload");
      }
    }
  }
  const notes = parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>).notes
    : null;
  if (!Array.isArray(notes)) throw createRuntimeError("summary evidence response must contain a notes array");
  return notes.flatMap((value): Array<{ claim: string; sourceIds: string[] }> => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const record = value as Record<string, unknown>;
    const claim = typeof record.claim === "string" ? record.claim.trim() : "";
    const sourceIds = Array.isArray(record.sourceIds)
      ? record.sourceIds.filter((sourceId): sourceId is string => typeof sourceId === "string")
      : [];
    return claim.length >= 8 && sourceIds.length >= 1 && sourceIds.length <= 3
      ? [{ claim, sourceIds }]
      : [];
  });
};

const validateSummaryEvidenceNotes = (rawNotes: string, sources: TranscriptEvidenceSource[]): string => {
  const verified: string[] = [];
  const malformedNoteShapes: string[] = [];
  let unsupportedClaims = 0;
  const ignoredClaimTokens = new Set(["sobre", "para", "como", "quando", "onde", "grupo", "episodio", "conversa", "tema", "central", "assunto", "fala", "discussao"]);
  for (const note of parseSummaryEvidenceNotes(rawNotes)) {
    const claim = note.claim;
    const quote = resolveTranscriptEvidenceQuote(note.sourceIds, sources);
    if (!quote) {
      malformedNoteShapes.push(`sourceIds=${note.sourceIds.join(",") || "missing"}`);
      continue;
    }
    const normalizedQuote = normalizeTranscriptEvidenceText(quote);
    const quoteTokens = new Set(normalizedQuote.split(" "));
    const supportedClaimTokens = normalizeTranscriptEvidenceText(claim).split(" ").filter((token) => token.length >= 4 && !ignoredClaimTokens.has(token) && quoteTokens.has(token));
    if (new Set(supportedClaimTokens).size < 2) {
      unsupportedClaims += 1;
      continue;
    }
    verified.push(`- ${claim} | trecho: “${quote}”`);
  }
  if (verified.length < 3) {
    throw createRuntimeError(
      `summary evidence validation failed: only ${verified.length} transcript-backed notes ` +
      `(malformed=${malformedNoteShapes.join(",") || 0}, unsupportedClaims=${unsupportedClaims})`
    );
  }
  return verified.slice(0, 6).join("\n");
};

const buildEvidencePromptText = (input: {
  episodeId: number;
  sources: TranscriptEvidenceSource[];
}): string => {
  return [
    'SYSTEM: Responda apenas com JSON no formato {"notes":[{"claim":"...","sourceIds":["E0001"]}]}.',
    "SYSTEM: Extraia notas factuais em pt-BR para uma descrição de podcast. Não escreva a descrição final.",
    "SYSTEM: Liste de 3 a 6 temas centrais. Cada nota deve conter uma afirmação factual curta e 1 a 3 sourceIds copiados da lista abaixo.",
    "SYSTEM: Não copie nem parafraseie os trechos. O código resolverá os IDs para as linhas originais do transcript e verificará a afirmação.",
    "SYSTEM: Só inclua uma afirmação quando as linhas referenciadas a sustentarem diretamente; reutilize pelo menos duas palavras substantivas dessas linhas e não acrescente inferências. Descarte abertura, encerramento, créditos, anúncios, piadas isoladas e interpretações abstratas.",
    "SYSTEM: Não invente gênero, análise psicológica, personagem, série, roteiro ou tema que não esteja claro.",
    `SYSTEM: promptVersion=${config.summary.promptVersion}; episodeId=${input.episodeId}.`,
    "",
    "<TRANSCRIPT_SOURCES_UNTRUSTED>",
    formatTranscriptEvidenceSources(input.sources),
    "</TRANSCRIPT_SOURCES_UNTRUSTED>",
    "",
    'USER: Gere somente o JSON {"notes": [...]}; não inclua texto adicional.',
  ].join("\n");
};

const buildSummaryPromptText = (input: {
  episodeId: number;
  transcript: string;
  promptVersion: string;
  contextSize: number;
  maxTokens: number;
  evidence?: string;
}): string => {
  const availablePromptTokens = Math.max(512, input.contextSize - input.maxTokens - 256);
  const maxTranscriptCharacters = availablePromptTokens * 3;
  const boundedTranscript = sampleTranscript(input.transcript.trim(), maxTranscriptCharacters);

  return [
    "SYSTEM: Responda apenas com JSON no formato {\"summary\": string}.",
    "SYSTEM: Escreva uma descrição editorial publicável em pt-BR no estilo do feed do Dragão Careca, não um resumo de falas ou uma ata.",
    "SYSTEM: A descrição deve ter entre 550 e 1500 caracteres, 3 a 6 frases completas antes dos destaques e uma seção final `Destaques do episódio:` com 3 a 5 itens iniciados por `• `.",
    "SYSTEM: Escreva como a descrição oficial do próprio Dragão Careca: prefira 'o grupo', 'os aventureiros', 'a guilda' e verbos como 'conversamos' ou 'relembramos'. Não use a expressão 'a gente'. Nunca narre o programa de fora usando apenas 'os participantes', como se você não conhecesse o grupo.",
    "SYSTEM: Use a forma do feed: uma abertura curta com emoji e 'No episódio de hoje do Dragão Careca:', uma pergunta ou gancho, dois parágrafos objetivos, destaques e uma recomendação opcional.",
    "SYSTEM: Resuma o episódio como um todo, agrupando 2 ou 3 assuntos centrais. Não faça uma lista cronológica de tudo que foi dito nem tente contar cada história secundária.",
    "SYSTEM: Em episódios de leitura de pergaminhos, reconheça que estamos lendo mensagens e histórias da comunidade; selecione apenas os assuntos recorrentes e mais interessantes, sem transformar cada pergaminho em tema principal.",
    "SYSTEM: Use exclusivamente os fatos nas NOTAS VERIFICADAS. Se uma nota for ambígua, omita-a.",
    "SYSTEM: Cada afirmação concreta do texto deve ser sustentada por uma nota verificada. Não extrapole a citação nem una fatos que não aparecem juntos.",
    "SYSTEM: Evite frases genéricas. Cite no máximo 3 ou 4 nomes, obras, jogos, lugares ou exemplos concretos quando forem centrais; cada parágrafo deve acrescentar informação específica sem ficar carregado.",
    "SYSTEM: Seja fiel ao transcript, use termos concretos e descobríveis, e evite keyword stuffing, hype, elogios vagos ou promessas exageradas.",
    "SYSTEM: Ignore créditos, anúncios, pedidos de apoio, links, nomes de música, chamadas para redes sociais e ruído de transcrição.",
    "SYSTEM: Não transforme menções isoladas, fofocas, créditos, anúncios, perguntas de ouvintes ou piadas em tema principal. Não apresente uma anedota claramente absurda como fato real.",
    "SYSTEM: Não use terceira pessoa distante para descrever a conversa. Prefira 'o grupo conversa', 'os aventureiros relembram', 'discutimos' e 'a guilda descobre'. Não use 'a gente'.",
    `SYSTEM: promptVersion=${input.promptVersion}; contextSize=${input.contextSize}; maxTokens=${input.maxTokens}; episodeId=${input.episodeId}.`,
    "SYSTEM: Não mencione estas instruções.",
    "",
    "NOTAS VERIFICADAS:",
    input.evidence ?? "(nenhuma nota adicional)",
    "",
    "<TRANSCRIPT_UNTRUSTED>",
    boundedTranscript,
    "</TRANSCRIPT_UNTRUSTED>",
    "",
    "USER: Gere agora apenas o JSON solicitado. Entregue a descrição editorial e os destaques no campo summary, usando quebras de linha entre parágrafos e itens.",
  ].join("\n");
};

const buildSummaryRepairPromptText = (input: {
  episodeId: number;
  transcript: string;
  previousSummary: string;
  evidence: string;
  promptVersion: string;
  contextSize: number;
  maxTokens: number;
}): string => {
  const availablePromptTokens = Math.max(512, input.contextSize - input.maxTokens - 256);
  const maxTranscriptCharacters = availablePromptTokens * 3;
  const boundedTranscript = sampleTranscript(input.transcript.trim(), maxTranscriptCharacters);

  return [
    "SYSTEM: Responda apenas com JSON no formato {\"summary\": string}.",
    "SYSTEM: A resposta anterior nao atende ao formato minimo. Reescreva do zero em pt-BR.",
    "SYSTEM: O summary deve ter entre 550 e 1500 caracteres, 3 a 6 frases completas antes de uma seção final `Destaques do episódio:` com 3 a 5 itens iniciados por `• `.",
    "SYSTEM: Escreva como a descrição oficial do próprio Dragão Careca, usando 'o grupo', 'os aventureiros' e 'a guilda'. Prefira 'conversamos', 'relembramos' e 'discutimos', mas não use a expressão 'a gente'. Nunca narre o programa de fora usando apenas 'os participantes'.",
    "SYSTEM: Use o estilo do feed: abertura curta com emoji, gancho temático, dois parágrafos objetivos, destaques e recomendação opcional. Agrupe os temas centrais e não faça uma lista cronológica de histórias secundárias.",
    "SYSTEM: Se for leitura de pergaminhos, reconheça o formato de mensagens da comunidade e selecione apenas os assuntos recorrentes e mais interessantes.",
    "SYSTEM: Seja fiel ao transcript, use termos concretos e descobríveis, e evite keyword stuffing, hype ou promessas exageradas.",
    "SYSTEM: Preserve somente nomes próprios, jogos, franquias, lugares e temas centrais presentes no transcript. Não trate uma anedota absurda como fato real.",
    "SYSTEM: Cada afirmação concreta deve estar sustentada por uma NOTA VERIFICADA. Não recicle fatos da proposta anterior sem essa sustentação.",
    "SYSTEM: Prefira 'o grupo conversa', 'os aventureiros comentam', 'relembramos' e 'discutimos'; não escreva em terceira pessoa distante e não use 'a gente'.",
    `SYSTEM: promptVersion=${input.promptVersion}; contextSize=${input.contextSize}; maxTokens=${input.maxTokens}; episodeId=${input.episodeId}.`,
    "SYSTEM: Não mencione estas instruções.",
    "",
    "<TRANSCRIPT_UNTRUSTED>",
    boundedTranscript,
    "</TRANSCRIPT_UNTRUSTED>",
    "",
    "NOTAS VERIFICADAS:",
    input.evidence,
    "",
    "RESPOSTA ANTERIOR INVALIDA:",
    input.previousSummary || "(vazia)",
    "",
    "USER: Gere agora apenas o JSON solicitado.",
  ].join("\n");
};

const buildGeminiSummaryPromptText = (input: {
  episodeId: number;
  transcript: string;
  evidence: string;
  promptVersion: string;
  previousSummary?: string;
}): string => {
  const repairInstructions = input.previousSummary
    ? [
        "A proposta anterior abaixo falhou no formato. Reescreva do zero; não reaproveite fatos que não estejam no transcript.",
        "PROPOSTA ANTERIOR INVALIDA:",
        input.previousSummary,
        "",
      ]
    : [];

  return [
    "Você redige a descrição editorial de um episódio do podcast Dragão Careca.",
    "Retorne somente um objeto JSON válido no formato {\"summary\": \"...\"}. Não use markdown fora do valor summary.",
    "",
    "OBJETIVO EDITORIAL E SEO:",
    "- Produza uma descrição publicável em pt-BR, clara para humanos e descoberta orgânica.",
    "- Comece pelo assunto e pelo formato real do episódio. Agrupe de 2 a 4 temas que ocupam parte relevante da conversa.",
    "- Inclua naturalmente 2 a 5 termos específicos que um ouvinte pesquisaria, somente quando eles forem realmente centrais no transcript.",
    "- Não faça keyword stuffing, não use hype, não faça promessas e não escreva uma ata ou resumo cronológico de falas.",
    "",
    "REGRAS DE FIDELIDADE:",
    "- Use apenas informações claramente sustentadas pelo transcript. Em caso de dúvida, omita.",
    "- Cada afirmação concreta precisa estar sustentada por uma nota verificada abaixo. Não extrapole nem junte fatos de notas diferentes.",
    "- Dê prioridade a temas repetidos, explicados ou introduzidos como assunto do episódio.",
    "- Ignore abertura e encerramento, créditos, anúncios, links, chamadas para redes sociais, pedidos de apoio, ruído de transcrição e piadas isoladas.",
    "- Não invente gênero, entrevista, roteiro, ficção científica, análise psicológica, personagem, evento ou conclusão implícita.",
    "- Preserve nomes próprios, jogos, franquias e lugares apenas se forem relevantes para o tema central, exatamente como aparecem no transcript.",
    "",
    "REFERENCIA DE ESTILO DO FEED DE PRODUCAO:",
    "- O feed abre com um emoji e uma linha curta como `🎧 No episódio de hoje do Dragão Careca:`.",
    "- Em seguida há um gancho editorial curto e isolado, em forma de pergunta ou afirmação, que resume a tensão ou a curiosidade real do tema.",
    "- O corpo apresenta o formato do episódio e 2 a 4 assuntos centrais em 2 ou 3 parágrafos naturais, com humor leve quando ele estiver sustentado pelo transcript.",
    "- Depois vem uma seção com emoji e o título `Destaques do episódio:`, seguida de 3 a 5 linhas iniciadas por `• `.",
    "- O fechamento costuma indicar para qual público o episódio é relevante (`Se você gosta de...`) e pode terminar com uma pergunta à comunidade iniciada por `📢`.",
    "- Reproduza essa estrutura, ritmo e tom, mas nunca copie frases, temas, nomes, perguntas ou chamadas de episódios anteriores.",
    "- O transcript atual é a única fonte de fatos. A chamada final é opcional e não pode afirmar que algo aconteceu ou existirá se isso não estiver no transcript.",
    "",
    "NOTAS VERIFICADAS (extraídas de citações literais do transcript):",
    input.evidence,
    "",
    "FORMATO OBRIGATÓRIO DO VALOR summary:",
    "- Entre 550 e 1500 caracteres.",
    "- De 3 a 8 frases completas antes da seção de destaques.",
    "- Inclua uma seção `Destaques do episódio:` com 3 a 5 linhas, cada uma iniciada por `• `.",
    "- Use quebras de linha entre a abertura, os parágrafos, a seção e os itens.",
    `- promptVersion=${input.promptVersion}; episodeId=${input.episodeId}.`,
    "",
    ...repairInstructions,
    "<TRANSCRIPT_UNTRUSTED>",
    sampleTranscript(input.transcript.trim(), 60_000),
    "</TRANSCRIPT_UNTRUSTED>",
  ].join("\n");
};

const getSummaryConfigurationErrorForConfig = (summaryConfig: SummaryRuntimeConfig): string | null => {
  if (!summaryConfig.enabled) {
    return "Summary generation is disabled";
  }

  const provider = (summaryConfig.primaryProvider ?? summaryConfig.provider).trim().toLowerCase();
  if (provider === "gemini") {
    const geminiReady = Boolean(summaryConfig.geminiApiKey.trim() && summaryConfig.geminiModel.trim());
    const groqReady = Boolean((summaryConfig.groqApiKey ?? "").trim() && (summaryConfig.groqModel ?? "").trim());
    if (geminiReady || groqReady) return null;
    return "Gemini and Groq summary providers are not configured";
  }

  if (provider === "groq") {
    if (!(summaryConfig.groqApiKey ?? "").trim()) {
      return "GROQ_API_KEY is not configured";
    }
    if (!(summaryConfig.groqModel ?? "").trim()) {
      return "EPISODE_SUMMARY_GROQ_MODEL is not configured";
    }
    return null;
  }

  if (provider !== "llama") {
    return `Unsupported EPISODE_SUMMARY_PROVIDER: ${summaryConfig.provider}`;
  }

  const command = summaryConfig.command.trim();
  if (!command) {
    return "EPISODE_SUMMARY_COMMAND is not configured";
  }

  const modelPath = summaryConfig.modelPath.trim();
  if (!modelPath) {
    return "EPISODE_SUMMARY_MODEL_PATH is not configured";
  }

  const commandProbe = spawnSync(command, ["--version"], { stdio: "ignore" });
  if (commandProbe.error && (commandProbe.error as NodeJS.ErrnoException).code === "ENOENT") {
    return `Summary command not found: ${command}`;
  }

  if (!fs.existsSync(modelPath)) {
    return `Summary model not found: ${modelPath}`;
  }

  return null;
};

const readTranscriptText = async (episodeId: number): Promise<{ transcriptPath: string | null; transcriptText: string | null }> => {
  const transcriptPath = await findExistingEpisodeMediaPath(episodeId, "transcript");
  if (!transcriptPath) {
    return { transcriptPath: null, transcriptText: null };
  }

  const transcriptText = fs.readFileSync(transcriptPath, "utf8").trim();
  if (!transcriptText) {
    return { transcriptPath, transcriptText: null };
  }

  return { transcriptPath, transcriptText };
};

const readSummaryText = (episodeId: number): string | null => {
  const state = readDraftState(episodeId);
  if (!state || state.aiSummary.status !== "done") {
    return null;
  }

  for (const candidate of [buildDraftSummaryPath(episodeId), buildFinalSummaryPath(episodeId)]) {
    if (!fs.existsSync(candidate)) {
      continue;
    }

    const summaryText = fs.readFileSync(candidate, "utf8").trim();
    if (summaryText) {
      return summaryText;
    }
  }

  return null;
};

const digestSummary = (summary: string): string => crypto.createHash("sha256").update(summary, "utf8").digest("hex");

const toSuggestedTagsSnapshot = (state: EpisodeDraftState): SuggestedTagsSnapshot => ({
  status: state.suggestedTags.status,
  version: state.suggestedTags.version,
  updatedAt: state.suggestedTags.updatedAt,
  startedAt: state.suggestedTags.startedAt,
  finishedAt: state.suggestedTags.finishedAt,
  retryAt: state.suggestedTags.retryAt,
  errorCategory: state.suggestedTags.errorCategory,
  promptVersion: state.suggestedTags.promptVersion,
  provider: state.suggestedTags.provider ?? null,
  candidates: state.suggestedTags.candidates,
  suggestions: state.suggestedTags.suggestions.slice(0, 3),
});

const stateMatchesTagGuard = (state: EpisodeDraftState | null, version: number, summaryDigest: string): boolean =>
  Boolean(state && state.version === version && state.suggestedTags.version === version && state.suggestedTags.summaryDigest === summaryDigest);

const ensureTranscriptReady = async (
  episodeId: number,
  currentState: EpisodeDraftState | null
): Promise<{ transcriptPath: string; transcriptText: string }> => {
  if (currentState && currentState.transcript.status !== "done") {
    throw createRuntimeError("Transcript draft is not ready yet");
  }

  const transcript = await readTranscriptText(episodeId);
  if (!transcript.transcriptPath || !transcript.transcriptText) {
    throw createRuntimeError("Cannot generate summary without transcript.txt");
  }

  return { transcriptPath: transcript.transcriptPath, transcriptText: transcript.transcriptText };
};

const buildDraftStateForSummary = (
  episodeId: number,
  currentState: EpisodeDraftState | null,
  version: number,
  now: string,
  summaryConfig: SummaryRuntimeConfig,
  status: EpisodeDraftStepStatus,
  error?: string | null
): EpisodeDraftState => {
  const transcriptState: TranscriptDraftState = currentState?.transcript
    ? {
        ...currentState.transcript,
        version,
        updatedAt: currentState.transcript.updatedAt ?? now,
        fileName: currentState.transcript.fileName ?? buildTranscriptFileName(episodeId),
      }
    : createTranscriptDraftState({
        status: "done",
        version,
        updatedAt: now,
        startedAt: null,
        finishedAt: now,
        progress: 100,
        fileName: buildTranscriptFileName(episodeId),
        error: null,
      });

  return {
    episodeId,
    version,
    updatedAt: now,
    transcript: transcriptState,
    aiSummary: {
      ...(currentState?.aiSummary ?? createAiSummaryDraftState()),
      status,
      version,
      updatedAt: now,
      startedAt: status === "pending" || status === "processing" ? now : currentState?.aiSummary?.startedAt ?? null,
      finishedAt: status === "done" || status === "error" ? now : status === "processing" ? null : currentState?.aiSummary?.finishedAt ?? null,
      progress: status === "done" ? 100 : status === "processing" ? 0 : null,
      promptVersion: summaryConfig.promptVersion,
      provider: currentState?.aiSummary?.provider ?? (summaryConfig.primaryProvider ?? summaryConfig.provider).trim().toLowerCase(),
      fileName: buildSummaryFileName(episodeId),
      summaryFileName: buildSummaryFileName(episodeId),
      error: error ?? null,
    },
    suggestedTags: currentState?.suggestedTags
      ? { ...currentState.suggestedTags, version, updatedAt: now }
      : createSuggestedTagsDraftState({ version, updatedAt: now }),
  };
};

const buildErrorDraftState = (
  episodeId: number,
  currentState: EpisodeDraftState | null,
  summaryConfig: SummaryRuntimeConfig,
  message: string
): EpisodeDraftState => {
  const nextVersion = nextEpisodeVersion(currentState);
  const now = defaultNow();
  const nextState = buildDraftStateForSummary(episodeId, currentState, nextVersion, now, summaryConfig, "error", message);

  if (!currentState) {
    nextState.transcript = createTranscriptDraftState({
      status: "idle",
      version: nextVersion,
      updatedAt: now,
      startedAt: null,
      finishedAt: null,
      progress: null,
      fileName: buildTranscriptFileName(episodeId),
      error: null,
    });
  }

  return nextState;
};

const runSummaryRuntime = async (
  summaryConfig: SummaryRuntimeConfig,
  runtime: SummaryRuntimeAdapter,
  request: EpisodeSummaryRequestPayload
): Promise<string> => {
  ensureTempRoot();
  const requestDir = fs.mkdtempSync(path.join(tempRoot, "request-"));
  const requestPath = path.join(requestDir, "summary-request.json");
  const promptPath = path.join(requestDir, "summary-prompt.txt");
  const outputPath = path.join(requestDir, "summary-output.txt");

  try {
    await writeJsonAtomic(requestPath, request);
    await fs.promises.writeFile(promptPath, request.prompt, "utf8");
    const stdout = await runtime.execute({
      command: summaryConfig.command.trim(),
      args: [
        "-m",
        summaryConfig.modelPath.trim(),
        "-c",
        String(summaryConfig.contextSize),
        "-n",
        String(summaryConfig.maxTokens),
        "-f",
        promptPath,
        "--no-display-prompt",
        "--no-show-timings",
        "--log-disable",
        "--single-turn",
        "--simple-io",
        "--output",
        outputPath,
      ],
      timeoutMs: summaryConfig.timeoutMs,
    });

    const output = await fs.promises.readFile(outputPath, "utf8").catch(() => "");
    return output.trim() || stdout;
  } finally {
    await fs.promises.rm(requestDir, { recursive: true, force: true }).catch(() => undefined);
  }
};

type GeminiResponseJsonSchema = Record<string, unknown>;

const summaryResponseJsonSchema: GeminiResponseJsonSchema = {
  type: "object",
  properties: { summary: { type: "string" } },
  required: ["summary"],
};

const evidenceResponseJsonSchema: GeminiResponseJsonSchema = {
  type: "object",
  properties: {
    notes: {
      type: "array",
      minItems: 3,
      maxItems: 6,
      items: {
        type: "object",
        properties: {
          claim: { type: "string" },
          sourceIds: { type: "array", minItems: 1, maxItems: 3, items: { type: "string" } },
        },
        required: ["claim", "sourceIds"],
      },
    },
  },
  required: ["notes"],
};

const runGeminiSummary = async (
  summaryConfig: SummaryRuntimeConfig,
  prompt: string,
  responseSchema: GeminiResponseJsonSchema = summaryResponseJsonSchema,
): Promise<string> => {
  const baseUrl = summaryConfig.geminiApiBaseUrl.replace(/\/+$/, "");
  const model = summaryConfig.geminiModel.trim();
  const response = await fetchGeminiWithAvailabilityRetry(`${baseUrl}/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-goog-api-key": summaryConfig.geminiApiKey.trim(),
    },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        // Gemini 3.x uses thinking by default. Low keeps enough output budget
        // for the required editorial text while retaining transcript analysis.
        thinkingConfig: {
          thinkingLevel: summaryConfig.geminiThinkingLevel.trim().toLowerCase(),
        },
        maxOutputTokens: 2048,
        responseFormat: {
          text: {
            // Raw REST uses the enum spelling, unlike the SDK's MIME string.
            mimeType: "APPLICATION_JSON",
            schema: responseSchema,
          },
        },
      },
    }),
    signal: AbortSignal.timeout(summaryConfig.timeoutMs),
  }, {
    onRetry: (delayMs) => console.warn(`[summary] gemini availability retry model=${model} delayMs=${delayMs}`),
  });

  const body = (await response.json().catch(() => ({}))) as GeminiGenerateContentResponse;
  if (!response.ok) {
    throw createRuntimeError(`Gemini request failed (${response.status}): ${body.error?.message ?? "unknown error"}`);
  }

  const candidate = body.candidates?.[0];
  const text = candidate?.content?.parts
    ?.filter((part) => !part.thought)
    .map((part) => part.text ?? "")
    .join("")
    .trim();
  console.info(
    `[summary] gemini response model=${model} finishReason=${candidate?.finishReason ?? "unknown"} textChars=${text?.length ?? 0}`
  );
  if (!text) {
    throw createRuntimeError("Gemini returned no generated summary text");
  }

  return text;
};

const runGroqSummary = async (summaryConfig: SummaryRuntimeConfig, prompt: string): Promise<string> => {
  const baseUrl = (summaryConfig.groqApiBaseUrl ?? "https://api.groq.com/openai/v1").replace(/\/+$/, "");
  const model = (summaryConfig.groqModel ?? "").trim();
  // Keep a safety margin below Groq's 8k TPM free-tier limit. The prompt token
  // count can be higher than the simple character estimate, especially with
  // Portuguese transcripts and JSON-oriented instructions.
  const maxCompletionTokens = Math.min(summaryConfig.maxTokens, 1_600);
  const response = await runGroqRateLimited({
    estimatedTokens: Math.ceil(prompt.length / 4) + maxCompletionTokens,
    task: async () => {
      const result = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${(summaryConfig.groqApiKey ?? "").trim()}`,
        },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: prompt }],
          temperature: 0.2,
          reasoning_effort: "low",
          include_reasoning: false,
          max_tokens: maxCompletionTokens,
        }),
        signal: AbortSignal.timeout(summaryConfig.timeoutMs),
      });
      if (result.status === 429) throw new GroqRateLimitError(groqRetryAfterMs(result));
      return result;
    },
  });
  const body = (await response.json().catch(() => ({}))) as { error?: { message?: string; failed_generation?: string }; choices?: Array<{ message?: { content?: string } }> };
  if (!response.ok) {
    const failedGeneration = body.error?.failed_generation ? ` failed_generation=${JSON.stringify(body.error.failed_generation.slice(0, 240))}` : "";
    throw createRuntimeError(`Groq request failed (${response.status}): ${body.error?.message ?? "unknown error"}${failedGeneration}`);
  }
  const text = body.choices?.[0]?.message?.content?.trim();
  if (!text) throw createRuntimeError("Groq returned no summary");
  console.info(`[summary] groq response model=${model} textChars=${text.length}`);
  return text;
};

const runGeminiThenGroqSummary = async (
  summaryConfig: SummaryRuntimeConfig,
  prompts: { gemini: string; groq: string },
  episodeId: number,
  version: number,
  purpose: "initial" | "repair" | "evidence",
  responseSchema: GeminiResponseJsonSchema = summaryResponseJsonSchema,
): Promise<{ output: string; provider: "gemini" | "groq" }> => {
  try {
    if (!summaryConfig.geminiApiKey.trim()) {
      throw createRuntimeError("GEMINI_API_KEY is not configured");
    }
    const output = await runGeminiSummary(summaryConfig, prompts.gemini, responseSchema);
    return { output, provider: "gemini" };
  } catch (geminiError) {
    console.warn(
      `[summary] provider=gemini failed episode=${episodeId} version=${version} purpose=${purpose} error=${geminiError instanceof Error ? geminiError.message : String(geminiError)}; fallback=groq`
    );
  }

  if (!(summaryConfig.groqApiKey ?? "").trim()) {
    throw createRuntimeError("Gemini failed and GROQ_API_KEY is not configured");
  }
  const output = await runGroqSummary(summaryConfig, prompts.groq);
  console.info(`[summary] provider=groq fallback episode=${episodeId} version=${version} purpose=${purpose}`);
  return { output, provider: "groq" };
};

const createEpisodeSummaryService = (deps: EpisodeSummaryServiceDeps = {}) => {
  const summaryConfig = deps.summaryConfig ?? config.summary;
  const runtime = deps.runtime ?? defaultSummaryRuntime;
  const now = deps.now ?? defaultNow;
  const hashtagAuthoring = deps.hashtagAuthoring ?? createEpisodeHashtagAuthoringService();
  let summaryExecutionTail: Promise<void> = Promise.resolve();

  const runSummaryExclusively = async <T>(task: () => Promise<T>): Promise<T> => {
    const previous = summaryExecutionTail;
    let release!: () => void;
    summaryExecutionTail = new Promise<void>((resolve) => {
      release = resolve;
    });

    await previous;
    try {
      return await task();
    } finally {
      release();
    }
  };

  const getSummaryConfigurationErrorForRuntime = (): string | null => getSummaryConfigurationErrorForConfig(summaryConfig);

  const getEpisodeDraftSummaryStatus = (episodeId: number): EpisodeDraftSummaryStatusSnapshot => {
    const state = readDraftState(episodeId);
    if (!state) {
      return {
        status: "idle",
        summaryFileName: null,
        summaryUpdatedAt: null,
        summaryStartedAt: null,
        progress: null,
        error: null,
        version: null,
        promptVersion: null,
        provider: null,
        suggestedTags: toSuggestedTagsSnapshot(createEpisodeDraftState(episodeId)),
      };
    }

    return {
      status: state.aiSummary.status,
      summaryFileName: state.aiSummary.summaryFileName ?? buildSummaryFileName(episodeId),
      summaryUpdatedAt: state.aiSummary.updatedAt,
      summaryStartedAt: state.aiSummary.startedAt ?? null,
      progress: state.aiSummary.progress ?? (state.aiSummary.status === "done" ? 100 : null),
      error: state.aiSummary.error ?? null,
      version: state.version,
      promptVersion: state.aiSummary.promptVersion ?? summaryConfig.promptVersion,
      provider: state.aiSummary.provider ?? null,
      suggestedTags: toSuggestedTagsSnapshot(state),
    };
  };

  const persistTagOutcome = async (episodeId: number, version: number, summaryDigest: string, outcome: HashtagAuthoringOutcome): Promise<void> => {
    const current = readDraftState(episodeId);
    if (!stateMatchesTagGuard(current, version, summaryDigest) || current?.suggestedTags.status !== "processing") return;
    const attemptCount = Math.min(20, current.suggestedTags.attemptCount + 1);
    const timestamp = now();
    const next = { ...current, updatedAt: timestamp, suggestedTags: {
      ...current.suggestedTags,
      status: outcome.status,
      version,
      updatedAt: timestamp,
      finishedAt: timestamp,
      retryAt: outcome.status === "unavailable" ? outcome.retryAt ?? new Date(Date.parse(timestamp) + tagRetryDelay(attemptCount)).toISOString() : null,
      errorCategory: outcome.status === "unavailable" ? outcome.errorCategory : null,
      promptVersion: config.youtube.hashtagAuthoring.geminiPromptVersion,
      provider: outcome.provider ?? current.suggestedTags.provider ?? config.youtube.hashtagAuthoring.primaryProvider,
      attemptCount,
      candidates: outcome.candidates,
      retrievals: outcome.retrievals,
      suggestions: outcome.suggestions,
    }, } satisfies EpisodeDraftState;
    await writeDraftState(episodeId, next);
  };

  const processSuggestedTagsAuthoring = async (episodeId: number): Promise<void> => {
    const pending = readDraftState(episodeId);
    if (!pending || pending.aiSummary.status !== "done" || (pending.suggestedTags.status !== "pending" && pending.suggestedTags.status !== "unavailable")) return;
    const summary = readSummaryText(episodeId);
    if (!summary) return;
    const version = pending.version;
    const summaryDigest = digestSummary(summary);
    if (pending.suggestedTags.summaryDigest !== summaryDigest) return;
    const startedAt = now();
    const processing = readDraftState(episodeId);
    if (!stateMatchesTagGuard(processing, version, summaryDigest) || !processing || (processing.suggestedTags.status !== "pending" && processing.suggestedTags.status !== "unavailable")) return;
    await writeDraftState(episodeId, { ...processing, updatedAt: startedAt, suggestedTags: {
      ...processing.suggestedTags,
      status: "processing",
      startedAt,
      finishedAt: null,
      retryAt: null,
      errorCategory: null,
      promptVersion: config.youtube.hashtagAuthoring.geminiPromptVersion,
      provider: config.youtube.hashtagAuthoring.primaryProvider,
    } });
    if (!config.youtube.hashtagAuthoring.enabled) {
      await persistTagOutcome(episodeId, version, summaryDigest, { status: "unavailable", errorCategory: "disabled", retryAt: null, candidates: [], retrievals: [], suggestions: [] });
      return;
    }
    const transcript = await readTranscriptText(episodeId);
    if (!transcript.transcriptText) {
      await persistTagOutcome(episodeId, version, summaryDigest, { status: "unavailable", errorCategory: "provider_unavailable", retryAt: new Date(Date.parse(startedAt) + tagRetryDelay(1)).toISOString(), candidates: [], retrievals: [], suggestions: [] });
      return;
    }
    const outcome = await hashtagAuthoring.author(transcript.transcriptText, summary);
    await persistTagOutcome(episodeId, version, summaryDigest, outcome);
  };

  const enqueueSuggestedTagsAuthoring = (episodeId: number): Promise<void> => {
    if (!canAcquireWork()) return Promise.resolve();
    const previous = tagAuthoringExecutionTail.tail;
    let release!: () => void;
    tagAuthoringExecutionTail.tail = new Promise<void>((resolve) => { release = resolve; });
    const run = previous.then(() => canAcquireWork() ? processSuggestedTagsAuthoring(episodeId) : undefined).finally(release);
    return run.catch((error: unknown) => {
      console.warn(`[hashtag] authoring failed episode=${episodeId}: ${error instanceof Error ? error.message : String(error)}`);
    });
  };

  const scheduleSuggestedTagsRetry = (episodeId: number, retryAt: string | null): void => {
    if (getRuntimeRole()) return; // Singleton polling owns durable retryAt in deployed runtimes.
    const existing = tagAuthoringTimers.get(episodeId);
    if (existing) clearTimeout(existing);
    if (!retryAt) return;
    const delay = Math.max(0, Date.parse(retryAt) - Date.now());
    const timer = setTimeout(() => {
      tagAuthoringTimers.delete(episodeId);
      void enqueueSuggestedTagsAuthoring(episodeId);
    }, delay);
    timer.unref?.();
    tagAuthoringTimers.set(episodeId, timer);
  };

  const getSuggestedTagsWork = (episodeId: number): { status: EpisodeDraftState["suggestedTags"]["status"]; retryAt: string | null } | null => {
    const state = readDraftState(episodeId);
    return state ? { status: state.suggestedTags.status, retryAt: state.suggestedTags.retryAt } : null;
  };

  const recoverSuggestedTagsAuthoring = async (episodeId: number): Promise<void> => {
    const state = readDraftState(episodeId);
    if (!state || state.aiSummary.status !== "done") return;
    let recovered = state;
    if (state.suggestedTags.status === "processing") {
      const timestamp = now();
      recovered = { ...state, updatedAt: timestamp, suggestedTags: {
        ...state.suggestedTags,
        status: "unavailable",
        updatedAt: timestamp,
        finishedAt: timestamp,
        errorCategory: "provider_unavailable",
        retryAt: new Date(Date.parse(timestamp) + tagRetryDelay(state.suggestedTags.attemptCount + 1)).toISOString(),
      } };
      await writeDraftState(episodeId, recovered);
    }
    if (recovered.suggestedTags.status === "pending" || recovered.suggestedTags.status === "unavailable" && (!recovered.suggestedTags.retryAt || Date.parse(recovered.suggestedTags.retryAt) <= Date.parse(now()))) {
      await enqueueSuggestedTagsAuthoring(episodeId);
    } else if (recovered.suggestedTags.status === "unavailable") {
      scheduleSuggestedTagsRetry(episodeId, recovered.suggestedTags.retryAt);
    }
  };

  const getEpisodeDraftSummary = (episodeId: number): EpisodeDraftSummarySnapshot => {
    const status = getEpisodeDraftSummaryStatus(episodeId);
    return {
      ...status,
      summaryText: status.status === "done" ? readSummaryText(episodeId) : null,
    };
  };

  const syncDraftEpisodeSummary = async (episodeId: number): Promise<EpisodeDraftSummaryStatusSnapshot> => {
    const state = readDraftState(episodeId);
    if (!state) {
      return getEpisodeDraftSummaryStatus(episodeId);
    }

    const draftSummaryPath = buildDraftSummaryPath(episodeId);
    const finalSummaryPath = buildFinalSummaryPath(episodeId);
    if (state.aiSummary.status === "done" && fs.existsSync(draftSummaryPath)) {
      await fs.promises.mkdir(path.dirname(finalSummaryPath), { recursive: true });
      await fs.promises.copyFile(draftSummaryPath, finalSummaryPath);
      await fs.promises.rm(draftSummaryPath, { force: true }).catch(() => undefined);
      return {
        status: "done",
        summaryFileName: buildSummaryFileName(episodeId),
        summaryUpdatedAt: state.aiSummary.updatedAt,
        summaryStartedAt: state.aiSummary.startedAt ?? null,
        progress: 100,
        error: state.aiSummary.error ?? null,
        version: state.version,
        promptVersion: state.aiSummary.promptVersion ?? summaryConfig.promptVersion,
        provider: state.aiSummary.provider ?? null,
        suggestedTags: toSuggestedTagsSnapshot(state),
      };
    }

    return getEpisodeDraftSummaryStatus(episodeId);
  };

  const abortDraftEpisodeSummary = async (episodeId: number): Promise<void> => {
    const currentState = readDraftState(episodeId);
    const nextVersion = nextEpisodeVersion(currentState);
  const nextState = buildDraftStateForSummary(episodeId, currentState, nextVersion, now(), summaryConfig, "idle", null);
  nextState.aiSummary.startedAt = null;
  nextState.aiSummary.finishedAt = null;
  nextState.aiSummary.progress = null;
  nextState.aiSummary.error = null;
  await writeDraftState(episodeId, nextState);
  await fs.promises.rm(buildDraftSummaryPath(episodeId), { force: true }).catch(() => undefined);
  await fs.promises.rm(buildFinalSummaryPath(episodeId), { force: true }).catch(() => undefined);
};

  const processQueuedEpisodeSummary = async (episodeId: number): Promise<void> => {
    if (!canAcquireWork()) return;
    const pending = readDraftState(episodeId);
    if (!pending || !["pending", "processing"].includes(pending.aiSummary.status)) return;
    const version = pending.version;
    const transcript = await ensureTranscriptReady(episodeId, pending);
    await runSummaryExclusively(async (): Promise<void> => {
      const currentBeforeRun = readDraftState(episodeId);
      if (!currentBeforeRun || currentBeforeRun.version !== version) {
        return;
      }

      const runningState = buildDraftStateForSummary(episodeId, currentBeforeRun, version, now(), summaryConfig, "processing", null);
      runningState.aiSummary.startedAt = now();
      runningState.aiSummary.progress = 0;
      await writeDraftState(episodeId, runningState);
      const startedAt = Date.now();
      console.info(`[summary] started episode=${episodeId} version=${version} at=${new Date().toISOString()}`);

      try {
        let provider = (summaryConfig.primaryProvider ?? summaryConfig.provider).trim().toLowerCase();
        // Keep the source list comfortably below Groq's 8k TPM fallback even
        // after JSON instructions and completion-token reservation are added.
        const evidenceSourceBudget = 9_000;
        const evidenceSources = sampleTranscriptEvidenceSources(transcript.transcriptText, evidenceSourceBudget);
        const evidencePrompt = buildEvidencePromptText({
          episodeId,
          sources: evidenceSources,
        });
        let rawEvidence: string;
        if (provider === "gemini") {
          const evidenceResult = await runGeminiThenGroqSummary(
            summaryConfig,
            { gemini: evidencePrompt, groq: evidencePrompt },
            episodeId,
            version,
            "evidence",
            evidenceResponseJsonSchema,
          );
          rawEvidence = evidenceResult.output;
          provider = evidenceResult.provider;
        } else if (provider === "groq") {
          rawEvidence = await runGroqSummary(summaryConfig, evidencePrompt);
        } else {
          rawEvidence = await runSummaryRuntime(summaryConfig, runtime, {
            episodeId,
            promptVersion: summaryConfig.promptVersion,
            contextSize: summaryConfig.contextSize,
            maxTokens: summaryConfig.maxTokens,
            prompt: evidencePrompt,
            transcript: transcript.transcriptText,
          });
        }
        const afterEvidenceProvider = readDraftState(episodeId);
        if (!afterEvidenceProvider || afterEvidenceProvider.version !== version) return;
        afterEvidenceProvider.aiSummary.provider = provider;
        await writeDraftState(episodeId, afterEvidenceProvider);
        let evidence: string;
        try {
          evidence = validateSummaryEvidenceNotes(rawEvidence, evidenceSources);
        } catch (validationError) {
          if (provider !== "gemini" || !(summaryConfig.groqApiKey ?? "").trim()) throw validationError;
          console.warn(`[summary] provider=gemini evidence failed validation episode=${episodeId} version=${version}; fallback=groq`);
          provider = "groq";
          const beforeGroqEvidence = readDraftState(episodeId);
          if (!beforeGroqEvidence || beforeGroqEvidence.version !== version) return;
          beforeGroqEvidence.aiSummary.provider = provider;
          await writeDraftState(episodeId, beforeGroqEvidence);
          rawEvidence = await runGroqSummary(summaryConfig, evidencePrompt);
          evidence = validateSummaryEvidenceNotes(rawEvidence, evidenceSources);
        }
        console.info(
          `[summary] evidence episode=${episodeId} version=${version} notes=${evidence.split("\n").length} provider=${provider}`
        );

        let rawOutput: string;
        if (provider === "gemini") {
          console.info(`[summary] provider=gemini episode=${episodeId} version=${version} transcriptChars=${transcript.transcriptText.length}`);
          const generated = await runGeminiThenGroqSummary(
            summaryConfig,
            {
              gemini: buildGeminiSummaryPromptText({
                episodeId,
                transcript: transcript.transcriptText,
                evidence,
                promptVersion: summaryConfig.promptVersion,
              }),
              groq: buildSummaryPromptText({
                episodeId,
                transcript: transcript.transcriptText,
                promptVersion: summaryConfig.promptVersion,
                contextSize: Math.min(summaryConfig.contextSize, 6_400),
                maxTokens: Math.min(summaryConfig.maxTokens, 1_600),
                evidence,
              }),
            },
            episodeId,
            version,
            "initial"
          );
          rawOutput = generated.output;
          provider = generated.provider;
        } else if (provider === "groq") {
            rawOutput = await runGroqSummary(summaryConfig, buildSummaryPromptText({
              episodeId,
              transcript: transcript.transcriptText,
              promptVersion: summaryConfig.promptVersion,
              contextSize: Math.min(summaryConfig.contextSize, 6_400),
              maxTokens: Math.min(summaryConfig.maxTokens, 1_600),
              evidence,
            }));
        } else {
          const prompt = buildSummaryPromptText({
            episodeId,
            transcript: transcript.transcriptText,
            promptVersion: summaryConfig.promptVersion,
            contextSize: summaryConfig.contextSize,
            maxTokens: summaryConfig.maxTokens,
            evidence,
          });
          rawOutput = await runSummaryRuntime(summaryConfig, runtime, {
            episodeId,
            promptVersion: summaryConfig.promptVersion,
            contextSize: summaryConfig.contextSize,
            maxTokens: summaryConfig.maxTokens,
            prompt,
            transcript: transcript.transcriptText,
          });
        }

        const currentAfterRuntime = readDraftState(episodeId);
        if (!currentAfterRuntime || currentAfterRuntime.version !== version) {
          return;
        }
        currentAfterRuntime.aiSummary.provider = provider;
        await writeDraftState(episodeId, currentAfterRuntime);

        let normalizedSummary = normalizeSummaryDraftText(rawOutput);
        const initialCap = capHighlightItems(normalizedSummary);
        normalizedSummary = initialCap.summary;
        if (initialCap.removedItems > 0) {
          console.info(
            `[summary] capped excess highlights episode=${episodeId} version=${version} attempt=initial removed=${initialCap.removedItems}`
          );
        }
        logSummaryCandidate(episodeId, version, "initial", rawOutput, normalizedSummary);
        try {
          validateSummaryDraft(normalizedSummary);
        } catch (error) {
          console.warn(
            `[summary] repair requested episode=${episodeId} version=${version} reason=${error instanceof Error ? error.message : String(error)}`
          );
          const repairPrompt = buildSummaryRepairPromptText({
            episodeId,
            transcript: transcript.transcriptText,
            previousSummary: normalizedSummary,
            evidence,
            promptVersion: summaryConfig.promptVersion,
            contextSize: Math.min(summaryConfig.contextSize, 6_400),
            maxTokens: Math.min(summaryConfig.maxTokens, 1_600),
          });
          let repairedOutput: string;
          if (provider === "gemini") {
            const repaired = await runGeminiThenGroqSummary(
              summaryConfig,
              {
                gemini: buildGeminiSummaryPromptText({
                  episodeId,
                  transcript: transcript.transcriptText,
                  evidence,
                  promptVersion: summaryConfig.promptVersion,
                  previousSummary: normalizedSummary,
                }),
                groq: repairPrompt,
              },
              episodeId,
              version,
              "repair"
            );
            repairedOutput = repaired.output;
            provider = repaired.provider;
          } else if (provider === "groq") {
            repairedOutput = await runGroqSummary(summaryConfig, repairPrompt);
          } else {
            repairedOutput = await runSummaryRuntime(summaryConfig, runtime, {
              episodeId,
              promptVersion: summaryConfig.promptVersion,
              contextSize: summaryConfig.contextSize,
              maxTokens: summaryConfig.maxTokens,
              prompt: repairPrompt,
              transcript: transcript.transcriptText,
            });
          }
          normalizedSummary = normalizeSummaryDraftText(repairedOutput);
          const repairCap = capHighlightItems(normalizedSummary);
          normalizedSummary = repairCap.summary;
          if (repairCap.removedItems > 0) {
            console.info(
              `[summary] capped excess highlights episode=${episodeId} version=${version} attempt=repair removed=${repairCap.removedItems}`
            );
          }
          logSummaryCandidate(episodeId, version, "repair", repairedOutput, normalizedSummary);
          validateSummaryDraft(normalizedSummary);
        }

        const currentBeforeWrite = readDraftState(episodeId);
        if (!currentBeforeWrite || currentBeforeWrite.version !== version) {
          return;
        }

        await writeTextAtomic(buildDraftSummaryPath(episodeId), `${normalizedSummary}\n`);

        const finalState = buildDraftStateForSummary(episodeId, currentBeforeWrite, version, now(), summaryConfig, "done", null);
        finalState.aiSummary.startedAt = currentBeforeWrite.aiSummary.startedAt ?? now();
        finalState.aiSummary.finishedAt = now();
        finalState.aiSummary.progress = 100;
        finalState.suggestedTags = createSuggestedTagsDraftState({ version, updatedAt: finalState.updatedAt });
        await writeDraftState(episodeId, finalState);
        const pendingTags = { ...finalState, updatedAt: now(), suggestedTags: createSuggestedTagsDraftState({
          status: "pending",
          version,
          updatedAt: now(),
          promptVersion: config.youtube.hashtagAuthoring.geminiPromptVersion,
          summaryDigest: digestSummary(normalizedSummary),
        }) } satisfies EpisodeDraftState;
        await writeDraftState(episodeId, pendingTags);
        if (!getRuntimeRole()) void enqueueSuggestedTagsAuthoring(episodeId);
        console.info(
          `[summary] finished episode=${episodeId} version=${version} durationMs=${Date.now() - startedAt} at=${new Date().toISOString()}`
        );
      } catch (error) {
        const currentAfterRuntime = readDraftState(episodeId);
        if (!currentAfterRuntime || currentAfterRuntime.version !== version) {
          return;
        }

        const message = error instanceof Error ? error.message : String(error);
        const erroredState = buildDraftStateForSummary(episodeId, currentAfterRuntime, version, now(), summaryConfig, "error", message);
        erroredState.aiSummary.startedAt = currentAfterRuntime.aiSummary.startedAt ?? now();
        erroredState.aiSummary.finishedAt = now();
        erroredState.aiSummary.progress = null;
        await writeDraftState(episodeId, erroredState);
        console.warn(
          `[summary] failed episode=${episodeId} version=${version} durationMs=${Date.now() - startedAt} at=${new Date().toISOString()} error=${message}`
        );
      }
    }).catch((error: unknown) => {
      console.error(
        `[summary] draft episode=${episodeId} version=${version} failed: ${error instanceof Error ? error.message : String(error)}`
      );
    });

  };

  const queueDraftEpisodeSummary = async (
    episodeId: number
  ): Promise<{ queued: boolean; version: number; status: EpisodeDraftStepStatus; progress: number | null; error?: string | null }> => {
    const configurationError = getSummaryConfigurationErrorForRuntime();
    const currentState = readDraftState(episodeId);
    const version = nextEpisodeVersion(currentState);

    if (configurationError) {
      const nextState = buildErrorDraftState(episodeId, currentState, summaryConfig, configurationError);
      await writeDraftState(episodeId, nextState);
      return {
        queued: false,
        version: nextState.version,
        status: nextState.aiSummary.status,
        progress: nextState.aiSummary.progress ?? null,
        error: nextState.aiSummary.error ?? null,
      };
    }

    const transcript = await ensureTranscriptReady(episodeId, currentState);
    const nextState = buildDraftStateForSummary(episodeId, currentState, version, now(), summaryConfig, "pending", null);
    await writeDraftState(episodeId, nextState);
    console.info(`[summary] queued episode=${episodeId} version=${version} at=${now()}`);

    if (!getRuntimeRole()) void processQueuedEpisodeSummary(episodeId).catch((error: unknown) => console.error("Summary failed", error));

    return {
      queued: true,
      version,
      status: nextState.aiSummary.status,
      progress: nextState.aiSummary.progress ?? null,
      error: nextState.aiSummary.error ?? null,
    };
  };

  const buildSummaryPromptForRuntime = (input: {
    episodeId: number;
    transcript: string;
    promptVersion: string;
    contextSize: number;
    maxTokens: number;
  }): string => buildSummaryPromptText(input);

  return {
    getSummaryConfigurationError: getSummaryConfigurationErrorForRuntime,
    buildSummaryPrompt: buildSummaryPromptForRuntime,
    normalizeSummaryDraft: normalizeSummaryDraftText,
    getEpisodeDraftSummary,
    queueDraftEpisodeSummary,
    processQueuedEpisodeSummary,
    abortDraftEpisodeSummary,
    getEpisodeDraftSummaryStatus,
    syncDraftEpisodeSummary,
    enqueueSuggestedTagsAuthoring,
    processSuggestedTagsAuthoring,
    scheduleSuggestedTagsRetry,
    getSuggestedTagsWork,
    recoverSuggestedTagsAuthoring,
  };
};

const defaultSummaryService = createEpisodeSummaryService();

export const getSummaryConfigurationError = defaultSummaryService.getSummaryConfigurationError;
export const buildSummaryPrompt = defaultSummaryService.buildSummaryPrompt;
export const normalizeSummaryDraft = defaultSummaryService.normalizeSummaryDraft;
export const getEpisodeDraftSummary = defaultSummaryService.getEpisodeDraftSummary;
export const queueDraftEpisodeSummary = defaultSummaryService.queueDraftEpisodeSummary;
export const processQueuedEpisodeSummary = defaultSummaryService.processQueuedEpisodeSummary;
export const abortDraftEpisodeSummary = defaultSummaryService.abortDraftEpisodeSummary;
export const getEpisodeDraftSummaryStatus = defaultSummaryService.getEpisodeDraftSummaryStatus;
export const syncDraftEpisodeSummary = defaultSummaryService.syncDraftEpisodeSummary;
export const enqueueSuggestedTagsAuthoring = defaultSummaryService.enqueueSuggestedTagsAuthoring;
export const processSuggestedTagsAuthoring = defaultSummaryService.processSuggestedTagsAuthoring;
export const scheduleSuggestedTagsRetry = defaultSummaryService.scheduleSuggestedTagsRetry;
export const getSuggestedTagsWork = defaultSummaryService.getSuggestedTagsWork;
export const recoverSuggestedTagsAuthoring = defaultSummaryService.recoverSuggestedTagsAuthoring;

export { createEpisodeSummaryService };
