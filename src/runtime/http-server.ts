import type { Server } from "node:http";
import { drainWorkers, isRuntimeDraining, markRuntimeReady, runtimeMetadata } from "./lifecycle";
import { installShutdown } from "./signals";

export const startHttpServer = (withWorkers: boolean): void => {
  let server: Server | undefined;
  let startup: Promise<void>;
  installShutdown(async () => {
    const closed = server ? new Promise<void>((resolve, reject) => {
      server!.close((error) => error ? reject(error) : resolve());
      server!.closeIdleConnections();
    }) : Promise.resolve();
    if (withWorkers) await drainWorkers();
    await startup;
    if (withWorkers) await drainWorkers();
    await closed;
  });
  startup = (async () => {
    const [{ app }, { config }, { connectDb }] = await Promise.all([
      import("../app.js"), import("../config/env.js"), import("../database/connect.js"),
    ]);
    await connectDb();
    if (isRuntimeDraining()) return;
    if (withWorkers) {
      const { startBackgroundWorkers } = await import("../worker-bootstrap.js");
      await startBackgroundWorkers();
    }
    if (isRuntimeDraining()) return;
    server = app.listen(config.port, "0.0.0.0", () => {
      markRuntimeReady();
      console.info("HTTP runtime ready", JSON.stringify({ ...runtimeMetadata(), port: (server!.address() as import("node:net").AddressInfo).port }));
    });
    server.on("error", (error) => { console.error("HTTP listener failed", error); process.exit(1); });
  })();
  startup.catch((error: unknown) => { console.error("Failed to start HTTP runtime", error); process.exit(1); });
};
