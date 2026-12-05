import { initializeRuntime, isRuntimeDraining, markRuntimeReady, runtimeMetadata } from "./runtime/lifecycle";
import { installShutdown } from "./runtime/signals";
import type { Server } from "node:http";

initializeRuntime("http");
let server: Server | undefined;
let startup: Promise<void>;
installShutdown(async () => {
  await startup;
  if (!server) return;
  await new Promise<void>((resolve, reject) => {
    server!.close((error) => error ? reject(error) : resolve());
    server!.closeIdleConnections();
  });
});
startup = (async () => {
  const [{ app }, { config }, { connectDb }] = await Promise.all([
    import("./app.js"), import("./config/env.js"), import("./database/connect.js"),
  ]);
  await connectDb();
  if (isRuntimeDraining()) return;
  server = app.listen(config.port, "0.0.0.0", () => {
    markRuntimeReady();
    console.info("HTTP runtime ready", JSON.stringify({ ...runtimeMetadata(), port: (server!.address() as import("node:net").AddressInfo).port }));
  });
  server.on("error", (error) => { console.error("HTTP listener failed", error); process.exit(1); });
})();
startup.catch((error: unknown) => { console.error("Failed to start HTTP runtime", error); process.exit(1); });
