import assert from "node:assert/strict";
import { normalizeTrailerTranscriptionSegments } from "../services/episode-transcription.service";

const transcript = [
  "0:00 Primeiro trecho do trailer.",
  "0:02 Segundo trecho com a mesma fonte.",
  "0:04 Último trecho.",
].join("\n");

const segments = normalizeTrailerTranscriptionSegments(transcript, 6);
assert.equal(segments.length, 3);
assert.ok(segments.every((segment) => segment.endSeconds > segment.startSeconds));
assert.ok(segments.every((segment, index) => index === 0 || segment.startSeconds >= segments[index - 1].endSeconds));
assert.equal(segments[0].text, "Primeiro trecho do trailer.");
assert.ok(segments[2].endSeconds <= 6);

const staleTranscript = normalizeTrailerTranscriptionSegments("0:00 resultado antigo", 1);
assert.notEqual(staleTranscript[0]?.text, segments[0]?.text);

const duplicateStarts = normalizeTrailerTranscriptionSegments([
  "0:02 Primeira frase no mesmo instante.",
  "0:02 Segunda frase no mesmo instante.",
  "0:03 Próxima fala.",
].join("\n\n"), 5);
assert.equal(duplicateStarts.length, 2, "equal Groq cue starts are consolidated rather than overlapped");
assert.equal(duplicateStarts[0].text, "Primeira frase no mesmo instante. Segunda frase no mesmo instante.");
assert.equal(duplicateStarts[0].endSeconds, duplicateStarts[1].startSeconds);
assert.ok(duplicateStarts.every((segment, index) => index === 0 || segment.startSeconds >= duplicateStarts[index - 1].endSeconds));

const fractionalStarts = normalizeTrailerTranscriptionSegments([
  "0:00.125 Frase precisa.",
  "0:02.375 Próxima frase.",
].join("\n"), 4);
assert.deepEqual(fractionalStarts.map((segment) => segment.startSeconds), [0.125, 2.375]);
assert.equal(fractionalStarts[0].endSeconds, 2.375, "cue end cannot overlap the next cue start");
assert.ok(fractionalStarts.every((segment) => segment.endSeconds > segment.startSeconds));

const outOfRangeCue = normalizeTrailerTranscriptionSegments("0:05 Fala após o fim do áudio.", 4);
assert.equal(outOfRangeCue.length, 1, "out-of-range provider text stays available for transcript review");
assert.equal(outOfRangeCue[0].text, "Fala após o fim do áudio.");
assert.ok(outOfRangeCue[0].startSeconds > 4, "the caption quality gate can reject the invalid timing explicitly");

console.log("Trailer worker transcription verifier passed: timestamped cues are normalized and source results remain distinguishable.");
