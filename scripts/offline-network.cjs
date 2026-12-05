// Verification preload, never part of the runtime image. Fail before live transport.
const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
function allowed(value) {
  const hostname = value?.hostname ?? value?.host ?? new URL(value?.url ?? value).hostname;
  return ["127.0.0.1", "localhost", "::1", "[::1]"].includes(hostname);
}
function deny(value) {
  let safe = false;
  try { safe = allowed(value); } catch {}
  if (safe) return;
  if (process.env.OFFLINE_NETWORK_LOG) fs.appendFileSync(process.env.OFFLINE_NETWORK_LOG, "blocked\n");
  throw new Error("OFFLINE_NETWORK_BLOCKED: providers are prohibited in verification");
}
const originalFetch = globalThis.fetch;
globalThis.fetch = (value, options) => { deny(value); return originalFetch(value, options); };
for (const module of [http, https]) {
  for (const name of ["request", "get"]) {
    const original = module[name];
    module[name] = function(value, ...args) { deny(value); return original.call(this, value, ...args); };
  }
}
