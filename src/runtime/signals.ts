import { beginRuntimeDrain, shutdownTimeoutMs } from "./lifecycle";

export const installShutdown = (stop: () => Promise<void>): void => {
  let stopping = false;
  const timeoutMs = shutdownTimeoutMs();
  const shutdown = (): void => {
    if (stopping) return;
    stopping = true;
    beginRuntimeDrain();
    const deadline = setTimeout(() => {
      console.error("Shutdown deadline exceeded; durable jobs require recovery by the next singleton");
      process.exit(1);
    }, timeoutMs);
    void stop().then(() => {
      clearTimeout(deadline);
      process.exit(0);
    }, (error: unknown) => {
      console.error("Shutdown failed", error);
      process.exit(1);
    });
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
};
