import { canAcquireWork, startPeriodicWorker } from "../runtime/lifecycle";
import { config } from "../config/env";
import { getDb } from "../database/sqlite";
import { generateGuildPresenceNotifications, generateGuildScheduledNotifications } from "../guild/notifications";


async function cycle() {
  const created = generateGuildScheduledNotifications(getDb());
  const presenceUrl = process.env.TAVERNA_INTERNAL_URL;
  const tavernSecret = process.env.TAVERNA_SECRET ?? "";
  if (presenceUrl && tavernSecret.length >= 32) {
    try {
      const response = await fetch(new URL("/presence", presenceUrl), { headers: { "X-Tavern-Key": tavernSecret }, signal: AbortSignal.timeout(5000) });
      if (canAcquireWork() && response.ok) generateGuildPresenceNotifications(getDb(), Number((await response.json() as { count?: unknown }).count));
    } catch (error) {
      console.warn("Guild Taverna presence unavailable", error instanceof Error ? error.message : String(error));
    }
  }
  if (!canAcquireWork()) return;
  const dispatchUrl = process.env.PUSH_DISPATCH_URL;
  const dispatchSecret = process.env.PUSH_DISPATCH_SECRET ?? "";
  if ((created || dispatchUrl) && dispatchUrl && dispatchSecret.length >= 32) {
    try {
      await fetch(dispatchUrl, { method: "POST", headers: { "X-Guild-Dispatch": dispatchSecret }, signal: AbortSignal.timeout(60_000) });
    } catch (error) {
      console.warn("Guild push transport unavailable; inbox remains durable", error instanceof Error ? error.message : String(error));
    }
  }
}

export async function startGuildNotificationWorker() {
  if (!config.guild.notifications.enabled) return async () => undefined;
  return startPeriodicWorker("guild-notification", config.guild.notifications.pollIntervalMs, cycle);
}
