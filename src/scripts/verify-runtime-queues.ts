import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

async function main() {
  const mode = process.argv[2];
  if (!mode) {
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "dc-runtime-queues-"));
    try {
      for (const role of ["http", "worker"]) {
        const result = spawnSync(process.execPath, [__filename, role], { cwd: fixture, encoding: "utf8", env: {
          ...process.env, RUNTIME_ROLE: role, MEDIA_STORAGE_ROOT: path.join(fixture, "media"),
          SQLITE_PATH: path.join(fixture, "fixture.sqlite"), GROQ_API_KEY: "offline", EPISODE_TRANSCRIPTION_PROVIDER: "groq", EPISODE_TRANSCRIPTION_ENABLED: "true",
        } });
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
      }
      console.log("Runtime queues verified: HTTP persists without providers; a separate worker consumes the saved summary.");
    } finally { fs.rmSync(fixture, { recursive: true, force: true }); }
    return;
  }
  const { initializeRuntime } = await import("../runtime/lifecycle.js");
  initializeRuntime(mode as "http" | "worker");
  const [{ createEpisodeSummaryService }, { config }, media] = await Promise.all([
    import("../services/episode-summary.service.js"), import("../config/env.js"), import("../services/episode-media-layout.service.js"),
  ]);
  const model = path.resolve("model.gguf");
  fs.writeFileSync(model, "synthetic");
  let providerCalls = 0;
  let tagCalls = 0;
  const service = createEpisodeSummaryService({
    hashtagAuthoring: { async author() { tagCalls++; return { status: "done", errorCategory: null, retryAt: null, candidates: [], retrievals: [], suggestions: [] }; } },
    summaryConfig: { ...config.summary, enabled: true, provider: "llama", primaryProvider: "llama", command: process.execPath, modelPath: model },
    runtime: { async execute(request) {
      providerCalls++;
      const promptIndex = request.args.indexOf("-f");
      assert.notEqual(promptIndex, -1, "summary runtime prompt argument missing");
      const promptPath = request.args[promptIndex + 1];
      assert.ok(promptPath, "summary runtime prompt file missing");
      const prompt = fs.readFileSync(promptPath, "utf8");
      if (prompt.includes("Extraia notas factuais")) {
        const evidenceSources = prompt.match(/<TRANSCRIPT_SOURCES_UNTRUSTED>([\s\S]*?)<\/TRANSCRIPT_SOURCES_UNTRUSTED>/)?.[1] ?? "";
        const sources = [...evidenceSources.matchAll(/^\[(E\d+)\](?:\s+\d{1,3}:\d{2}(?::\d{2})?)?\s+(.+)$/gmu)]
          .map((match) => ({ id: match[1], text: match[2] }))
          .slice(0, 3);
        assert.equal(sources.length, 3, "summary fixture needs three evidence sources");
        return JSON.stringify({ summary: JSON.stringify({ notes: sources.map(({ id, text }) => ({ claim: text, sourceIds: [id] })) }) });
      }
      const transcript = prompt.match(/<TRANSCRIPT_UNTRUSTED>([\s\S]*?)<\/TRANSCRIPT_UNTRUSTED>/)?.[1]?.trim();
      assert.ok(transcript, "summary runtime transcript missing");
      return JSON.stringify({ summary: "🎧 No episódio de hoje do Dragão Careca:\n\nComo RPG, games e cultura pop podem se encontrar na mesma conversa?\n\nNeste episódio, a guilda discute RPG, games e cultura pop com nomes e referências claras. A conversa mantém o foco em assuntos concretos, sem transformar termos pesquisáveis em keyword stuffing. É uma descrição para quem procura o episódio por temas nerds e referências citadas no papo.\n\n📜 Destaques do episódio:\n• RPG, games e cultura pop\n• nomes e referências citadas\n• termos concretos para busca\n\n🎮 Se você gosta de RPG, games e cultura pop, este episódio é pra você." });
    } },
  });
  if (mode === "http") {
    const transcript = media.getEpisodeMediaDraftTranscriptPath(123);
    fs.mkdirSync(path.dirname(transcript), { recursive: true });
    fs.writeFileSync(transcript, [
      "A conversa apresenta RPG, games e cultura pop.",
      "Os participantes comentam referências concretas e franquias conhecidas.",
      "O episódio aproxima jogos independentes e narrativas da comunidade.",
    ].join("\n"));
    assert.equal((await service.queueDraftEpisodeSummary(123)).queued, true);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(providerCalls, 0);
    assert.equal(service.getEpisodeDraftSummaryStatus(123).status, "pending");
    const transcription = await import("../services/episode-transcription.service.js");
    const queued = await transcription.queueDraftEpisodeTranscription(124, "groq");
    assert.equal(queued.queued, true);
    assert.equal(transcription.getEpisodeTranscriptionStatus(124).status, "pending");
  } else {
    assert.equal(service.getEpisodeDraftSummaryStatus(123).status, "pending");
    await service.processQueuedEpisodeSummary(123);
    assert.equal(service.getEpisodeDraftSummaryStatus(123).status, "done");
    assert.ok(providerCalls > 0);
    assert.equal(service.getSuggestedTagsWork(123)?.status, "pending", "follow-up work must remain durable for its own poller");
    config.youtube.hashtagAuthoring.enabled = true;
    const { episodeRepository } = await import("../database/repositories/episode.repository.js");
    assert.equal(episodeRepository.listAll().length, 0, "fixture has no finalized/public episode");
    const { runEpisodeHashtagAuthoringWorkerOnce } = await import("../workers/episode-hashtag-authoring.worker.js");
    await runEpisodeHashtagAuthoringWorkerOnce(service.recoverSuggestedTagsAuthoring);
    assert.equal(tagCalls, 1, "the managed hashtag poller must consume a draft staging workspace too");
    assert.equal(service.getSuggestedTagsWork(123)?.status, "done");
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
