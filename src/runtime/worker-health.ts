import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runtimeMetadata } from "./lifecycle";

export const workerHealthPath = () => process.env.API_WORKER_HEALTH_FILE ?? path.join(os.tmpdir(), "dragaocareca-worker-health.json");
export const writeWorkerHealth = (): void => {
  const target = workerHealthPath();
  const temporary = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify({ pid: process.pid, updatedAt: Date.now(), release: runtimeMetadata() }), { mode: 0o600 });
  fs.renameSync(temporary, target);
};
export const checkWorkerHealth = (): boolean => {
  try {
    const state = JSON.parse(fs.readFileSync(workerHealthPath(), "utf8"));
    process.kill(state.pid, 0);
    return state.release.role === "worker" && state.release.phase === "ready"
      && Date.now() - state.updatedAt >= 0 && Date.now() - state.updatedAt < 30000
      && state.release.commit === runtimeMetadata().commit;
  } catch { return false; }
};
