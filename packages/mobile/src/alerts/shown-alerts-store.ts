import { createShownAlerts } from "../lib/shown-alerts";

/** What this device showed lately, shared by the banner and the notifications. */
export const shownAlerts = createShownAlerts(Date.now);
