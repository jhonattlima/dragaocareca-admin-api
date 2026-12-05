import { canAcquireWork, startPeriodicWorker } from "../runtime/lifecycle";
import { config } from "../config/env";
import { processPendingLaunchNotifications } from "../services/launch-notification.service";

let activeRun: Promise<void> | null = null;

const runOnce = async (): Promise<void> => {
  if (!canAcquireWork()) return;
  if (activeRun) {
    return activeRun;
  }

  activeRun = (async () => {
    const result = await processPendingLaunchNotifications();
    if (result.processed > 0) {
      console.log(
        `Launch notification worker processed ${result.processed} pending episode(s); delivered=${result.delivered}; failed=${result.failed}`
      );
    }
  })().finally(() => {
    activeRun = null;
  });

  return activeRun;
};

export const startLaunchNotificationWorker = async (): Promise<() => Promise<void>> => {
  if (!config.promotion.legacyLaunchEnabled) {
    console.log("Launch notification worker disabled by PROMOTION_LEGACY_LAUNCH_ENABLED=false");
    return async () => undefined;
  }
  if (config.telegram.pollIntervalMs <= 0) {
    console.log("Launch notification worker disabled by TELEGRAM_POLL_INTERVAL_MS");
    return async () => undefined;
  }

  if (!config.promotion.sharedSecret || !config.promotion.launchNotificationBotUrl) {
    console.log("Launch notification worker disabled because API-to-bot notification authentication is missing");
    return async () => undefined;
  }

  return startPeriodicWorker("launch-notification", config.telegram.pollIntervalMs, runOnce);
};
