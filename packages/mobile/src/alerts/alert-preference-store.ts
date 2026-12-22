import { loadAlertsEnabled, saveAlertsEnabled } from "../native/preferences";
import { createAlertPreference } from "./alert-preference";

/** This device's "Show notifications" setting; `App` loads it at start. */
export const alertPreference = createAlertPreference({
    load: loadAlertsEnabled,
    save: saveAlertsEnabled,
});
