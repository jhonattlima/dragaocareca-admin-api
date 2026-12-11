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

console.log("Trailer worker transcription verifier passed: timestamped cues are normalized and source results remain distinguishable.");
