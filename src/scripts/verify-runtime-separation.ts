import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

async function main() {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "dc-runtime-separation-"));
  const root = path.resolve(__dirname, "../..");
  const children: ChildProcess[] = [];
  let heldPort: net.Server | undefined;
  const env = {
    ...process.env, NODE_ENV: "development", SQLITE_RESET: "false",
    SQLITE_PATH: path.join(fixture, "fixture.sqlite"), MEDIA_STORAGE_ROOT: path.join(fixture, "media"),
    MEDIA_BACKUP_ROOT: path.join(fixture, "backups"), GUILD_STORAGE_ROOT: path.join(fixture, "guild"),
    FEED_BASE_LINK: "https://example.test", FEED_AUDIO_BASE: "https://example.test", FEED_IMAGE_BASE: "https://example.test",
    FEED_TITLE: "Fixture", FEED_DESCRIPTION: "Fixture", FEED_SITE: "https://example.test",
    DISABLE_BACKGROUND_WORKERS: "true", RELEASE_SHA: "a".repeat(40), DEPLOYMENT_SLOT: "blue",
    SHUTDOWN_TIMEOUT_MS: "5000", OFFLINE_NETWORK_LOG: path.join(fixture, "network-denials"),
    API_WORKER_HEALTH_FILE: path.join(fixture, "worker-health.json"),
    NODE_OPTIONS: `--require=${JSON.stringify(path.join(root, "scripts/offline-network.cjs"))}`,
  };
  const launch = (entrypoint: string, extra: Record<string, string>) => {
    const child = spawn(process.execPath, [path.join(root, "dist", entrypoint)], { cwd: fixture, env: { ...env, ...extra }, stdio: ["ignore", "pipe", "pipe"] });
    children.push(child);
    let output = "";
    child.stdout!.on("data", (chunk) => { output += chunk; });
    child.stderr!.on("data", (chunk) => { output += chunk; });
    return { child, output: () => output };
  };
  const until = async (predicate: () => boolean, output: () => string) => {
    for (let i = 0; i < 200; i++) { if (predicate()) return; await delay(50); }
    throw new Error(`Runtime did not become ready: ${output()}`);
  };
  const stop = async (child: ChildProcess, signal: "SIGTERM" | "SIGINT" = "SIGTERM") => {
    const exited = once(child, "exit");
    child.kill(signal);
    const [code] = await exited;
    if (process.platform !== "win32") assert.equal(code, 0, "SIGTERM must drain and exit cleanly");
  };
  try {
    // Every opt-in flag is hostile to separation. HTTP must still start no worker.
    const http = launch("server.js", {
      RUNTIME_ROLE: "http", PORT: "0", ENABLE_METRICS_WORKERS: "true", ENABLE_TELEGRAM_WORKERS: "true",
      ENABLE_TRANSCRIPTION_WORKER: "true", ENABLE_HASHTAG_AUTHORING_WORKER: "true",
      ENABLE_YOUTUBE_TRAILER_JOB_WORKER: "true", ENABLE_SOCIAL_PUBLICATION_RETRY_WORKER: "true",
      TRAILER_CANDIDATE_RENDER_ENABLED: "true", GUILD_NOTIFICATION_WORKER_ENABLED: "true",
    });
    await until(() => /"port":\d+/.test(http.output()), http.output);
    const port = Number(/"port":(\d+)/.exec(http.output())![1]);
    const response = await fetch(`http://127.0.0.1:${port}/ready`);
    assert.equal(response.status, 200);
    const health = await response.json() as { release: { role: string; workers: number; commit: string } };
    assert.equal(health.release.role, "http");
    assert.equal(health.release.workers, 0);
    assert.equal(health.release.commit, env.RELEASE_SHA);
    assert.equal(fs.existsSync(env.OFFLINE_NETWORK_LOG), false, http.output());
    await stop(http.child);
    const interrupt = launch("http.js", { RUNTIME_ROLE: "", PORT: "0" });
    await until(() => /"port":\d+/.test(interrupt.output()), interrupt.output);
    const strictPort = Number(/"port":(\d+)/.exec(interrupt.output())![1]);
    const strict = await (await fetch(`http://127.0.0.1:${strictPort}/ready`)).json() as typeof health;
    assert.equal(strict.release.role, "http");
    assert.equal(strict.release.workers, 0);
    await stop(interrupt.child, "SIGINT");

    // The currently deployed Compose does not set RUNTIME_ROLE or start a second
    // service. A normal image update must preserve its HTTP + background runtime.
    const combined = launch("server.js", { RUNTIME_ROLE: "", PORT: "0" });
    await until(() => /"port":\d+/.test(combined.output()), combined.output);
    const combinedPort = Number(/"port":(\d+)/.exec(combined.output())![1]);
    const compatible = await (await fetch(`http://127.0.0.1:${combinedPort}/ready`)).json() as typeof health;
    assert.equal(compatible.release.role, "combined");
    assert.ok(compatible.release.workers >= 3, "existing deployment must retain its background work");
    assert.equal(fs.existsSync(env.OFFLINE_NETWORK_LOG), false, combined.output());
    await stop(combined.child);

    // If worker.js tried to bind the public HTTP port, it would fail with EADDRINUSE.
    heldPort = net.createServer();
    heldPort.listen(0, "127.0.0.1");
    await once(heldPort, "listening");
    const workerPort = (heldPort.address() as net.AddressInfo).port;
    const worker = launch("worker.js", { RUNTIME_ROLE: "worker", PORT: String(workerPort) });
    await until(() => worker.output().includes("Worker runtime ready"), worker.output);
    assert.equal(worker.child.exitCode, null, worker.output());
    const state = JSON.parse(fs.readFileSync(env.API_WORKER_HEALTH_FILE, "utf8"));
    assert.equal(state.release.role, "worker");
    assert.ok(state.release.workers >= 3);
    assert.equal(fs.existsSync(env.OFFLINE_NETWORK_LOG), false, worker.output());
    await stop(worker.child);
    if (process.platform !== "win32") {
      const drained = JSON.parse(fs.readFileSync(env.API_WORKER_HEALTH_FILE, "utf8"));
      assert.equal(drained.release.phase, "draining");
    }
    const wrongRole = launch("server.js", { RUNTIME_ROLE: "worker" });
    const [code] = await once(wrongRole.child, "exit");
    assert.notEqual(code, 0, "mismatched command/role must fail closed");
    console.log(`Runtime separation verified: HTTP without workers, worker without HTTP, no providers.${process.platform === "win32" ? " POSIX SIGTERM assertion runs in Linux CI." : " SIGTERM drained both processes."}`);
  } finally {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await new Promise<void>((resolve) => heldPort ? heldPort.close(() => resolve()) : resolve());
    // Only this uniquely-created disposable fixture is removed.
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
