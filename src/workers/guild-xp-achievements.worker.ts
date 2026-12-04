import { getDb } from "../database/sqlite";
import { reconcileGuildXpAchievements } from "../guild/xp-achievements";

let timer: NodeJS.Timeout | undefined;
export function startGuildXpAchievementWorker() {
  if (timer) return;
  const run = () => {
    try {
      reconcileGuildXpAchievements(getDb());
    } catch (error) {
      console.error("Guild XP achievement reconciliation failed", error);
    }
  };
  run();
  timer = setInterval(run, 60_000);
  timer.unref();
}
