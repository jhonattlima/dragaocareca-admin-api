import { initializeRuntime } from "./runtime/lifecycle";
import { startHttpServer } from "./runtime/http-server";

initializeRuntime("http");
startHttpServer(false);
