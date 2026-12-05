import { initializeRuntime } from "./runtime/lifecycle";
import { startHttpServer } from "./runtime/http-server";

// Existing Compose runs this command without a runtime role. Preserve its one
// HTTP + workers process until deployment explicitly selects split runtimes.
const role = process.env.RUNTIME_ROLE || "combined";
if (role !== "http" && role !== "combined") throw new Error("Runtime role does not match the selected entrypoint");
initializeRuntime(role);
startHttpServer(role === "combined");
