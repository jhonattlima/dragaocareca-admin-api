import { startPeriodicWorker } from "../runtime/lifecycle";
import { getDb } from "../database/sqlite";
import { reconcileGuildXpAchievements } from "../guild/xp-achievements";

export const startGuildXpAchievementWorker = () => startPeriodicWorker(
  "guild-xp-achievements", 60_000,
  async () => { reconcileGuildXpAchievements(getDb()); },
);
