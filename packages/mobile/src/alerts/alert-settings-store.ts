import { loadAlertSettings, saveAlertSettings } from "../native/preferences";
import { createAlertSettings } from "./alert-settings";

/** This device's notification switches; `App` loads them at start. */
export const alertSettings = createAlertSettings({
    load: loadAlertSettings,
    save: saveAlertSettings,
});
