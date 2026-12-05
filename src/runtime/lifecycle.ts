export type RuntimeRole = "http" | "worker" | "combined";
export type StopWorker = () => Promise<void>;
let role: RuntimeRole | undefined;
let phase: "starting" | "ready" | "draining" = "starting";
const startedAt = new Date().toISOString();
const workers = new Map<string, StopWorker>();
const periodicStarts = new Map<string, Promise<StopWorker>>();

export const initializeRuntime = (expected: RuntimeRole): void => {
  if (role || (process.env.RUNTIME_ROLE && process.env.RUNTIME_ROLE !== expected)) {
    throw new Error("Runtime role does not match the selected entrypoint");
  }
  role = expected;
};
export const getRuntimeRole = (): RuntimeRole | undefined => role;
export const canAcquireWork = (): boolean => role !== "http" && phase !== "draining";
export const isRuntimeDraining = (): boolean => phase === "draining";
export const markRuntimeReady = (): void => { if (phase !== "draining") phase = "ready"; };
export const beginRuntimeDrain = (): void => { phase = "draining"; };
export const runtimeMetadata = () => ({
  commit: /^[a-f0-9]{40}$/i.test(process.env.RELEASE_SHA ?? "") ? process.env.RELEASE_SHA!.toLowerCase() : "unknown",
  role: role ?? "standalone",
  startedAt,
  slot: /^(blue|green|single)$/.test(process.env.DEPLOYMENT_SLOT ?? "") ? process.env.DEPLOYMENT_SLOT : null,
  phase,
  workers: workers.size,
});

// Register before the first await: SIGTERM during an initial job must also drain it.
export const registerWorker = (name: string, stop: StopWorker): void => {
  if (!canAcquireWork()) throw new Error("Background work is prohibited in this runtime");
  if (workers.has(name)) throw new Error(`Worker already registered: ${name}`);
  workers.set(name, stop);
};
export const unregisterWorker = (name: string): void => {
  workers.delete(name);
  periodicStarts.delete(name);
};
export const drainWorkers = async (): Promise<void> => {
  beginRuntimeDrain();
  // Each stop clears acquisition synchronously, before waiting for an active lease/job.
  const results = await Promise.allSettled([...workers.values()].map((stop) => stop()));
  if (results.some((result) => result.status === "rejected")) throw new Error("Worker drain failed");
};

const createPeriodicWorker = async (
  name: string,
  intervalMs: number,
  task: () => Promise<unknown>,
  options: { backgroundInitialRun?: boolean } = {},
): Promise<StopWorker> => {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let active: Promise<void> | undefined;
  const stop = async (): Promise<void> => {
    stopped = true;
    if (timer) clearInterval(timer);
    await active;
    unregisterWorker(name);
  };
  registerWorker(name, stop);
  const run = (): Promise<void> => {
    if (stopped || !canAcquireWork()) return Promise.resolve();
    if (active) return active;
    active = Promise.resolve().then(() => !stopped && canAcquireWork() ? task() : undefined).then(() => undefined)
      .catch((error: unknown) => console.error(`${name} worker failed`, error))
      .finally(() => { active = undefined; });
    return active;
  };
  const first = run();
  if (!options.backgroundInitialRun) await first;
  if (!stopped && canAcquireWork()) timer = setInterval(() => { void run(); }, intervalMs);
  return stop;
};

export const startPeriodicWorker = (
  name: string,
  intervalMs: number,
  task: () => Promise<unknown>,
  options: { backgroundInitialRun?: boolean } = {},
): Promise<StopWorker> => {
  // Concurrent callers share the first pass and stop handle, without a second timer.
  const existing = periodicStarts.get(name);
  if (existing) return existing;
  const starting = createPeriodicWorker(name, intervalMs, task, options).catch((error: unknown) => {
    periodicStarts.delete(name);
    throw error;
  });
  periodicStarts.set(name, starting);
  return starting;
};

export const shutdownTimeoutMs = (): number => {
  const value = process.env.SHUTDOWN_TIMEOUT_MS ?? "90000";
  if (!/^\d+$/.test(value) || Number(value) < 100 || Number(value) > 300000) {
    throw new Error("SHUTDOWN_TIMEOUT_MS must be between 100 and 300000");
  }
  return Number(value);
};
