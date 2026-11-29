import { config } from "../config/env";
import { getDb } from "../database/sqlite";
import { generateGuildPresenceNotifications, generateGuildScheduledNotifications } from "../guild/notifications";

let timer: NodeJS.Timeout | undefined;

async function cycle() {
  const created = generateGuildScheduledNotifications(getDb());
  const presenceUrl = process.env.TAVERNA_INTERNAL_URL;
  const tavernSecret = process.env.TAVERNA_SECRET ?? "";
  if (presenceUrl && tavernSecret.length >= 32) {
    try {
      const response = await fetch(new URL("/presence", presenceUrl), { headers: { "X-Tavern-Key": tavernSecret }, signal: AbortSignal.timeout(5000) });
      if (response.ok) generateGuildPresenceNotifications(getDb(), Number((await response.json() as { count?: unknown }).count));
    } catch (error) {
      console.warn("Guild Taverna presence unavailable", error instanceof Error ? error.message : String(error));
    }
  }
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
  if (!config.guild.notifications.enabled || timer) return;
  await cycle();
  timer = setInterval(() => void cycle().catch((error) => console.error("Guild notification cycle failed", error)), config.guild.notifications.pollIntervalMs);
  timer.unref();
}
