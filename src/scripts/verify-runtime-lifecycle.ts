import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { canAcquireWork, drainWorkers, initializeRuntime, runtimeMetadata, startPeriodicWorker } from "../runtime/lifecycle";

async function main() {
  initializeRuntime("worker");
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  let acquired = 0;
  let completed = false;
  const starting = startPeriodicWorker("leased-fixture", 5, async () => {
    acquired++;
    entered();
    await blocked;
    // Represents a batch: shutdown must not claim the next durable job.
    if (canAcquireWork()) acquired++;
    completed = true;
  });
  const repeated = startPeriodicWorker("leased-fixture", 5, async () => {
    throw new Error("A concurrent start must not create another poller");
  });
  assert.equal(repeated, starting);
  await started;
  assert.equal(runtimeMetadata().workers, 1, "initial pass must already be registered");
  let drained = false;
  const drain = drainWorkers().then(() => { drained = true; });
  await delay(30);
  assert.equal(drained, false, "drain must await the active lease, including startup");
  assert.equal(canAcquireWork(), false);
  release();
  await Promise.all([starting, drain]);
  assert.equal(completed, true);
  assert.equal(acquired, 1);
  await delay(30);
  assert.equal(acquired, 1, "startup/finally must not rearm a stopped poller");
  assert.equal(runtimeMetadata().workers, 0);
  await assert.rejects(startPeriodicWorker("late", 5, async () => {}), /prohibited/);
  console.log("Runtime lifecycle verified: initial lease drained, no reacquisition or rearming.");
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
