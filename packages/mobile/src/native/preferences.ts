import AsyncStorage from "@react-native-async-storage/async-storage";

import { clampTerminalFontSize, DEFAULT_TERMINAL_FONT_SIZE } from "../terminal/terminal-font-size";

const LAST_MACHINE_KEY = "taskflow.lastMachineId";
const SIDEBAR_WIDTH_KEY = "taskflow.sidebarWidth";
const TERMINAL_FONT_SIZE_KEY = "taskflow.terminalFontSize";
const ALERTS_ENABLED_KEY = "taskflow.alertsEnabled";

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

/** `DEFAULT_TERMINAL_FONT_SIZE` unless this device stored another one. */
export async function loadTerminalFontSize(): Promise<number> {
    const raw = await AsyncStorage.getItem(TERMINAL_FONT_SIZE_KEY);
    return raw === null ? DEFAULT_TERMINAL_FONT_SIZE : clampTerminalFontSize(Number(raw));
}

export async function saveTerminalFontSize(size: number): Promise<void> {
    await AsyncStorage.setItem(TERMINAL_FONT_SIZE_KEY, String(size));
}

/** Null when this device never changed it. */
export async function loadAlertsEnabled(): Promise<boolean | null> {
    const raw = await AsyncStorage.getItem(ALERTS_ENABLED_KEY);
    return raw === null ? null : raw !== "false";
}

export async function saveAlertsEnabled(enabled: boolean): Promise<void> {
    await AsyncStorage.setItem(ALERTS_ENABLED_KEY, String(enabled));
}
