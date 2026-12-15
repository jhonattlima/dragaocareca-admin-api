# Feat-15 — Trailer transcript names and sentence casing

The trailer transcription request gives Groq the canonical participant spellings `Troah`, `Bron`, `Galdrim`, and `Tiamat`, plus a concise instruction to use natural Brazilian Portuguese punctuation and sentence casing. The prompt is applied only to Groq requests that collect trailer word timings; full-episode transcription is unchanged.

After provider transcription, trailer-only text normalization maps the observed whole-word variants `Troar` → `Troah` and `Brown` → `Bron`, standardizes casing for all four known participant names, repairs whitespace around punctuation, uppercases sentence starts, and lowercases the first word of a continued timestamped phrase unless it is a known participant name. Cue timestamps, segment order, word count, and audio-bound word intervals are preserved. The spelling corrections are intentionally limited to the observed aliases and canonical participant list.

This does not identify speakers, assign names by voice, or change caption colors. The transcript remains editable by the operator, and the generated trailer must still be reviewed. `npm run typecheck` and `npm run build` pass.
