export type TranscriptEvidenceSource = {
  id: string;
  timestamp: string | null;
  text: string;
};

const MAX_SOURCE_LENGTH = 220;
const SAMPLE_BUCKETS = 6;

export const normalizeTranscriptEvidenceText = (value: string): string => value
  .normalize("NFKD")
  .replace(/\p{M}/gu, "")
  .toLocaleLowerCase("pt-BR")
  .replace(/[^\p{L}\p{N}]+/gu, " ")
  .trim()
  .replace(/\s+/gu, " ");

const splitLongSource = (text: string): string[] => {
  const chunks: string[] = [];
  let remaining = text.trim();
  while (remaining.length > MAX_SOURCE_LENGTH) {
    let splitAt = remaining.lastIndexOf(" ", MAX_SOURCE_LENGTH);
    if (splitAt < Math.floor(MAX_SOURCE_LENGTH / 2)) splitAt = MAX_SOURCE_LENGTH;
    chunks.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
};

const parseTranscriptSources = (transcript: string): Array<Omit<TranscriptEvidenceSource, "id">> => {
  const sources: Array<Omit<TranscriptEvidenceSource, "id">> = [];
  const timestampPattern = /^((?:\d{1,3}:)?\d{1,2}:\d{2})\s+(.+)$/u;
  for (const rawLine of transcript.replace(/\r/gu, "").split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(timestampPattern);
    const timestamp = match?.[1] ?? null;
    const text = (match?.[2] ?? line).trim();
    for (const chunk of splitLongSource(text)) {
      sources.push({ timestamp, text: chunk });
    }
  }
  return sources;
};

export const sampleTranscriptEvidenceSources = (transcript: string, maxCharacters: number): TranscriptEvidenceSource[] => {
  const sources = parseTranscriptSources(transcript);
  if (sources.length === 0) return [];
  const totalCharacters = sources.reduce((sum, source) => sum + source.text.length, 0);
  let selected = sources;
  if (totalCharacters > maxCharacters && sources.length > SAMPLE_BUCKETS) {
    const selectedIndices = new Set<number>();
    const bucketBudget = Math.max(1, Math.floor(maxCharacters / SAMPLE_BUCKETS));
    for (let bucket = 0; bucket < SAMPLE_BUCKETS; bucket += 1) {
      const start = Math.floor((bucket * sources.length) / SAMPLE_BUCKETS);
      const end = Math.floor(((bucket + 1) * sources.length) / SAMPLE_BUCKETS);
      const bucketSources = sources.slice(start, end);
      const bucketCharacters = bucketSources.reduce((sum, source) => sum + source.text.length, 0);
      const targetCount = Math.max(1, Math.min(bucketSources.length, Math.floor(bucketBudget / Math.max(1, bucketCharacters / bucketSources.length))));
      const stride = bucketSources.length / targetCount;
      for (let index = 0; index < targetCount; index += 1) {
        selectedIndices.add(start + Math.min(bucketSources.length - 1, Math.floor(index * stride)));
      }
    }
    selected = [...selectedIndices].sort((left, right) => left - right).map((index) => sources[index]);
  }

  return selected.map((source, index) => ({ ...source, id: `E${String(index + 1).padStart(4, "0")}` }));
};

export const formatTranscriptEvidenceSources = (sources: TranscriptEvidenceSource[]): string =>
  sources.map((source) => `[${source.id}]${source.timestamp ? ` ${source.timestamp}` : ""} ${source.text}`).join("\n");

export const resolveTranscriptEvidenceQuote = (
  sourceIds: string[],
  sources: TranscriptEvidenceSource[],
  maxCharacters = 720,
): string | null => {
  const sourceById = new Map(sources.map((source) => [source.id, source]));
  const quoteParts: string[] = [];
  let quoteLength = 0;
  for (const sourceId of sourceIds.slice(0, 3)) {
    const source = sourceById.get(sourceId);
    if (!source) continue;
    const separatorLength = quoteParts.length > 0 ? 1 : 0;
    const available = maxCharacters - quoteLength - separatorLength;
    if (available <= 0) break;
    const text = source.text.length > available ? source.text.slice(0, available).trimEnd() : source.text;
    if (text) {
      quoteParts.push(text);
      quoteLength += separatorLength + text.length;
    }
  }
  const quote = quoteParts.join(" ").trim();
  return quote.length >= 20 ? quote : null;
};
