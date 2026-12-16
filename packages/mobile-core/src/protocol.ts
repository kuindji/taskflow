import type { SystemInfo } from "@taskflow/shared";

export type MobileProtocolVerdict = "ok" | "update-suggested" | "app-outdated" | "backend-outdated";

/**
 * Compares the app's mobile protocol version with the window the backend reports. A desktop
 * `PROTOCOL_VERSION` bump alone does not affect the phone.
 */
export function checkMobileProtocol(info: SystemInfo, appVersion: number): MobileProtocolVerdict {
    const range = info.mobileProtocol;
    if (!range) return "backend-outdated";
    if (appVersion < range.minSupported) return "app-outdated";
    if (range.current < appVersion) return "backend-outdated";
    if (range.current > appVersion) return "update-suggested";
    return "ok";
}
