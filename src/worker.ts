import { initializeRuntime, drainWorkers, isRuntimeDraining, markRuntimeReady, runtimeMetadata } from "./runtime/lifecycle";
import { installShutdown } from "./runtime/signals";
import { writeWorkerHealth } from "./runtime/worker-health";

initializeRuntime("worker");
writeWorkerHealth(); // Invalidate a leftover ready heartbeat before startup maintenance.
let heartbeat: NodeJS.Timeout | undefined;
let startup: Promise<void>;
installShutdown(async () => {
  if (heartbeat) clearInterval(heartbeat);
  writeWorkerHealth(); // Draining workers must immediately fail readiness.
  await drainWorkers();
  await startup; // Includes maintenance and the first pass of every starter.
  await drainWorkers();
});
startup = (async () => {
  const [{ connectDb }, { startBackgroundWorkers }] = await Promise.all([
    import("./database/connect.js"), import("./worker-bootstrap.js"),
  ]);
  await connectDb();
  if (isRuntimeDraining()) return;
  await startBackgroundWorkers();
  if (isRuntimeDraining()) return;
  markRuntimeReady();
  writeWorkerHealth();
  heartbeat = setInterval(writeWorkerHealth, 10000);
  console.info("Worker runtime ready", runtimeMetadata());
})();
startup.catch((error: unknown) => { console.error("Failed to start worker runtime", error); process.exit(1); });
