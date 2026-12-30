import AsyncStorage from "@react-native-async-storage/async-storage";
import type { PhoneAlertSettings } from "@taskflow/shared";

import type { HomeView } from "../lib/home-view";
import { clampTerminalFontSize, DEFAULT_TERMINAL_FONT_SIZE } from "../terminal/terminal-font-size";

const LAST_MACHINE_KEY = "taskflow.lastMachineId";
const SIDEBAR_WIDTH_KEY = "taskflow.sidebarWidth";
const HOME_VIEW_KEY = "taskflow.homeView";
const TERMINAL_FONT_SIZE_KEY = "taskflow.terminalFontSize";

const ALERT_SETTINGS = ["enabled", "requests", "finished"] as const;
const ALERT_KEYS: Record<keyof PhoneAlertSettings, string> = {
    enabled: "taskflow.alertsEnabled",
    requests: "taskflow.alertRequests",
    finished: "taskflow.alertFinished",
};

let cachedSidebarWidth: number | null = null;

/** The last machine is not a secret, so it stays a plain preference. */
export async function loadLastMachineId(): Promise<string | null> {
    try {
        return await AsyncStorage.getItem(LAST_MACHINE_KEY);
    } catch {
        return null;
    }
}

export async function saveLastMachineId(id: string | null): Promise<void> {
    if (id === null) await AsyncStorage.removeItem(LAST_MACHINE_KEY);
    else await AsyncStorage.setItem(LAST_MACHINE_KEY, id);
}

/** Returns the last loaded or saved iPad sidebar width synchronously to avoid remount jumps. */
export function getCachedSidebarWidth(): number | null {
    return cachedSidebarWidth;
}

export async function loadSidebarWidth(): Promise<number | null> {
    try {
        const raw = await AsyncStorage.getItem(SIDEBAR_WIDTH_KEY);
        if (raw === null) return null;
        const parsed = Number(raw);
        if (!Number.isFinite(parsed) || parsed <= 0) return null;
        cachedSidebarWidth = Math.round(parsed);
        return cachedSidebarWidth;
    } catch {
        return null;
    }
}

export async function saveSidebarWidth(width: number): Promise<void> {
    const rounded = Math.round(width);
    cachedSidebarWidth = rounded;
    try {
        await AsyncStorage.setItem(SIDEBAR_WIDTH_KEY, String(rounded));
    } catch {
        // Ignore storage errors so resizing stays responsive.
    }
}

/** The projects unless this device stored the chats. */
export async function loadHomeView(): Promise<HomeView> {
    return (await AsyncStorage.getItem(HOME_VIEW_KEY)) === "chats" ? "chats" : "projects";
}

export async function saveHomeView(view: HomeView): Promise<void> {
    await AsyncStorage.setItem(HOME_VIEW_KEY, view);
}

/** `DEFAULT_TERMINAL_FONT_SIZE` unless this device stored another one. */
export async function loadTerminalFontSize(): Promise<number> {
    const raw = await AsyncStorage.getItem(TERMINAL_FONT_SIZE_KEY);
    return raw === null ? DEFAULT_TERMINAL_FONT_SIZE : clampTerminalFontSize(Number(raw));
}

export async function saveTerminalFontSize(size: number): Promise<void> {
    await AsyncStorage.setItem(TERMINAL_FONT_SIZE_KEY, String(size));
}

/** Leaves out the switches this device never changed. */
export async function loadAlertSettings(): Promise<Partial<PhoneAlertSettings>> {
    const stored = new Map(await AsyncStorage.multiGet(Object.values(ALERT_KEYS)));
    const settings: Partial<PhoneAlertSettings> = {};
    for (const name of ALERT_SETTINGS) {
        const raw = stored.get(ALERT_KEYS[name]);
        if (typeof raw === "string") settings[name] = raw !== "false";
    }
    return settings;
}

export async function saveAlertSettings(patch: Partial<PhoneAlertSettings>): Promise<void> {
    const pairs: [string, string][] = [];
    for (const name of ALERT_SETTINGS) {
        const value = patch[name];
        if (value !== undefined) pairs.push([ALERT_KEYS[name], String(value)]);
    }
    await AsyncStorage.multiSet(pairs);
}
