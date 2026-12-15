import assert from "node:assert/strict";
import {
  buildTrailerAssCaptions,
  buildTrailerCaptionRenderArgs,
  buildTrailerRenderArgs,
  TRAILER_RENDER_VISUAL_PROFILE,
  validateTrailerRenderEvidence,
  type TrailerRenderEvidence,
} from "../services/trailer-render-profile.service";

const assertThrows = (callback: () => unknown, pattern: RegExp): void => {
  assert.throws(callback, pattern);
};

const parseAssTimeCentiseconds = (value: string): number => {
  const match = /^(\d+):(\d{2}):(\d{2})\.(\d{2})$/u.exec(value);
  assert.ok(match, `expected ASS timestamp, received ${value}`);
  return Number(match[1]) * 360_000 + Number(match[2]) * 6_000 + Number(match[3]) * 100 + Number(match[4]);
};

const readDialogueIntervals = (ass: string): Array<{ layer: number; start: number; end: number; line: string }> => ass
  .split(/\r?\n/u)
  .filter((line) => line.startsWith("Dialogue:"))
  .map((line) => {
    const match = /^Dialogue: (\d+),([^,]+),([^,]+),/u.exec(line);
    assert.ok(match, `expected Dialogue start/end timestamps, received ${line}`);
    return { layer: Number(match[1]), start: parseAssTimeCentiseconds(match[2]), end: parseAssTimeCentiseconds(match[3]), line };
  });

const assertDialogueIntervalsDoNotOverlap = (ass: string, minimumGapCentiseconds: number): void => {
  const layers = new Set(readDialogueIntervals(ass).map((interval) => interval.layer));
  for (const layer of layers) {
    const intervals = readDialogueIntervals(ass).filter((interval) => interval.layer === layer);
    const visibleIntervals = intervals.map((interval) => {
      const leadMatch = /\\t\((\d+),/u.exec(interval.line);
      const visibleStart = interval.layer === 1 && leadMatch
        ? interval.start + Math.round(Number(leadMatch[1]) / 10)
        : interval.start;
      return { ...interval, visibleStart };
    });
    for (let index = 1; index < visibleIntervals.length; index += 1) {
      assert.ok(
        visibleIntervals[index - 1].end + minimumGapCentiseconds <= visibleIntervals[index].visibleStart,
        `visible caption events overlap or have too little gap on layer ${layer}: ${visibleIntervals[index - 1].line} | ${visibleIntervals[index].line}`,
      );
    }
  }
};

const validEvidence: TrailerRenderEvidence = {
  profile: {
    profileId: "square-reels-karaoke-v2",
    revision: 2,
    container: "mp4",
    videoCodec: "h264",
    audioCodec: "aac",
    pixelFormat: "yuv420p",
    fastStart: true,
    argvSha256: "a".repeat(64),
  },
  capability: {
    imageDigest: "sha256:" + "b".repeat(64),
    ffmpegVersion: "5.1.9",
    ffprobeVersion: "5.1.9",
    filters: ["showwaves", "geq", "alphamerge", "subtitles"],
    encoders: ["libx264", "aac"],
    fonts: ["Montserrat ExtraBold"],
  },
  provenance: {
    sourceSha256: "c".repeat(64),
    sourceBytes: 1200,
    sourceDurationSeconds: 3,
    outputSha256: "d".repeat(64),
    outputBytes: 4200,
    outputDurationSeconds: 3,
    outputVideo: { codec: "h264", pixelFormat: "yuv420p", width: 1280, height: 1280, sampleAspectRatio: "1:1" },
    outputAudio: { codec: "aac" },
    decoded: true,
  },
  measuredLimit: {
    maxInputBytes: 10_000,
    maxInputDurationSeconds: 30,
    timeoutMs: 60_000,
    minFreeBytes: 1_000_000,
    peakCpuPercent: 50,
    peakMemoryBytes: 100_000,
    peakDiskBytes: 10_000,
  },
  concurrency: 1,
  approved: false,
};

const run = (): void => {
  assert.equal(TRAILER_RENDER_VISUAL_PROFILE.width, 1280);
  assert.equal(TRAILER_RENDER_VISUAL_PROFILE.height, 1280);
  assert.equal(TRAILER_RENDER_VISUAL_PROFILE.captions.fontSize, 75);
  assert.equal(TRAILER_RENDER_VISUAL_PROFILE.revision, 6);
  assert.equal(TRAILER_RENDER_VISUAL_PROFILE.captions.primaryColor, "&H000000FF");
  assert.equal(TRAILER_RENDER_VISUAL_PROFILE.captions.maxLines, 2);
  assert.equal(TRAILER_RENDER_VISUAL_PROFILE.captions.horizontalPadding, 35);
  assert.equal(TRAILER_RENDER_VISUAL_PROFILE.captions.anchorY, 1143);
  assert.ok(TRAILER_RENDER_VISUAL_PROFILE.captions.anchorY > TRAILER_RENDER_VISUAL_PROFILE.captions.reservedTop);

  const renderArgs = buildTrailerRenderArgs({ coverPath: "/fixture/cover.jpg", audioPath: "/fixture/audio.mp3", outputPath: "/fixture/out.mp4", durationSeconds: 12.345 });
  const filterGraph = renderArgs[renderArgs.indexOf("-filter_complex") + 1];
  assert.ok(filterGraph.includes("showwaves=s=1280x220:mode=cline"));
  assert.ok(filterGraph.includes("alphamerge"));
  assert.ok(filterGraph.includes("geq=r='0+(255)*X/W':g='255+(-255)*X/W':b='255'"));
  assert.ok(filterGraph.includes("scale=1280:1280"));
  assert.ok(filterGraph.includes("overlay=0:820"));
  assert.ok(renderArgs.includes("avc1"));
  assert.deepEqual(renderArgs.slice(renderArgs.indexOf("-threads:v"), renderArgs.indexOf("-threads:v") + 2), ["-threads:v", "1"]);
  assert.throws(() => buildTrailerRenderArgs({ coverPath: "cover", audioPath: "audio", outputPath: "out", durationSeconds: 0 }), /duration/i);
  assert.throws(() => validateTrailerRenderEvidence({
    ...validEvidence,
    provenance: { ...validEvidence.provenance, outputVideo: { ...validEvidence.provenance.outputVideo, width: 1280, height: 720 } },
  }), /video stream facts/i);

  const ass = buildTrailerAssCaptions([{ words: [
    { startSeconds: 0, endSeconds: 3.8, text: "Uma frase bem comprida para testar quebra automática sem invadir a waveform {\\pos(1,1)}" },
  ] }]);
  assert.ok(ass.includes("PlayResY: 1280"));
  assert.ok(ass.includes("Style: Reels,Montserrat,75"));
  assert.equal(ass.split(/\r?\n/u).filter((line) => line.startsWith("Dialogue: 0,")).length, 2, "long Groq phrases split into consecutive fixed-size base caption cards");
  assert.equal(ass.split(/\r?\n/u).filter((line) => line.startsWith("Dialogue: 1,")).length, 2, "each fixed caption card has a separate karaoke fill layer");
  assert.ok(ass.includes("\\N"), "a long Groq phrase wraps within its fixed area");
  assert.equal(ass.includes("{\\fs55}") || ass.includes("{\\fs40}"), false, "all captions keep one font size");
  assert.ok(ass.includes("｛") && ass.includes("＼pos(1,1)"), "transcript text cannot inject ASS override tags");
  assert.ok(ass.includes("{\\an5\\pos(640,1143)}"), "one- and two-line caption cards share the same fixed center position");

  const wordTimedAss = buildTrailerAssCaptions([{ words: [{
    startSeconds: 1, endSeconds: 4, text: "Eu falo rápido",
    wordTimings: [
      { startSeconds: 1, endSeconds: 1.2, text: "Eu" },
      { startSeconds: 1.25, endSeconds: 1.6, text: "falo" },
      { startSeconds: 1.62, endSeconds: 2.1, text: "rápido" },
    ],
  }] }]);
  assert.ok(wordTimedAss.includes("{\\kf20}Eu {\\k5}{\\kf35}falo {\\k2}{\\kf48}rápido"), "karaoke fill follows individual Groq word onsets and durations");
  assert.ok(wordTimedAss.includes("Dialogue: 1,0:00:00.85,0:00:02.10,Karaoke"), "red karaoke layer begins 150 ms before the static white caption and remains visible to the same end");
  assert.ok(wordTimedAss.includes("\\t(150,151,\\alpha&H00&)"), "karaoke layer stays transparent until its early fill reaches the caption's display time");
  assert.equal(wordTimedAss.includes("{\\kf300}Eu falo rápido"), false, "karaoke does not stretch one fill across the full phrase");

  const overlappingPhraseAss = buildTrailerAssCaptions([{ words: [
    {
      startSeconds: 0,
      endSeconds: 1.5,
      text: "primeira frase",
      wordTimings: [
        { startSeconds: 0, endSeconds: 0.65, text: "primeira" },
        { startSeconds: 0.62, endSeconds: 1.5, text: "frase" },
      ],
    },
    {
      startSeconds: 1.2,
      endSeconds: 2,
      text: "segunda frase",
      wordTimings: [
        { startSeconds: 1.2, endSeconds: 1.55, text: "segunda" },
        { startSeconds: 1.52, endSeconds: 2, text: "frase" },
      ],
    },
  ] }]);
  assertDialogueIntervalsDoNotOverlap(overlappingPhraseAss, Math.ceil(100 / TRAILER_RENDER_VISUAL_PROFILE.frameRate));
  assert.equal(readDialogueIntervals(overlappingPhraseAss).filter((interval) => interval.layer === 0).length, 2, "both neighboring white caption cards remain visible");

  const longOverlappingPhraseAss = buildTrailerAssCaptions([{ words: [{
    startSeconds: 0,
    endSeconds: 2,
    text: "Uma legenda comprida quebra em cartões de tamanho fixo e horários das palavras podem se cruzar perto da quebra",
    wordTimings: "Uma legenda comprida quebra em cartões de tamanho fixo e horários das palavras podem se cruzar perto da quebra"
      .split(/\s+/u)
      .map((text, index) => ({ startSeconds: index * 0.16, endSeconds: index * 0.16 + 0.2, text })),
  }] }]);
  assertDialogueIntervalsDoNotOverlap(longOverlappingPhraseAss, Math.ceil(100 / TRAILER_RENDER_VISUAL_PROFILE.frameRate));

  const captionArgs = buildTrailerCaptionRenderArgs({ inputVideoPath: "/fixture/base.mp4", assPath: "/fixture/captions.ass", outputPath: "/fixture/final.mp4" });
  const captionFilter = captionArgs[captionArgs.indexOf("-vf") + 1];
  assert.ok(captionFilter.includes("fontsdir="));
  assert.ok(captionFilter.includes("setsar=1"));
  assert.deepEqual(captionArgs.slice(captionArgs.indexOf("-threads:v"), captionArgs.indexOf("-threads:v") + 2), ["-threads:v", "1"]);

  const originalFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = (() => { networkCalls += 1; throw new Error("network tripwire"); }) as typeof fetch;
  assert.deepEqual(validateTrailerRenderEvidence(validEvidence), validEvidence);
  assertThrows(() => validateTrailerRenderEvidence({ ...validEvidence, concurrency: 2 } as unknown as TrailerRenderEvidence), /concurrency/i);
  assertThrows(() => validateTrailerRenderEvidence({ ...validEvidence, approved: true } as unknown as TrailerRenderEvidence), /approved|measured/i);
  assertThrows(() => validateTrailerRenderEvidence({ ...validEvidence, capability: { ...validEvidence.capability, filters: [] } }), /showwaves/i);
  assertThrows(() => validateTrailerRenderEvidence({ ...validEvidence, provenance: { ...validEvidence.provenance, outputDurationSeconds: 4 } }), /duration/i);
  assertThrows(() => validateTrailerRenderEvidence({ ...validEvidence, measuredLimit: { ...validEvidence.measuredLimit, timeoutMs: 0 } }), /timeout|measured/i);
  assertThrows(() => validateTrailerRenderEvidence({ ...validEvidence, profile: { ...validEvidence.profile, container: "webm" } } as unknown as TrailerRenderEvidence), /container|codec/i);
  assertThrows(() => validateTrailerRenderEvidence({ ...validEvidence, capability: { ...validEvidence.capability, imageDigest: "not-a-digest" } }), /digest/i);
  assert.equal(networkCalls, 0, "offline verifier must not call fetch");
  globalThis.fetch = originalFetch;
  console.log("Trailer render profile verification passed.");
};

run();
