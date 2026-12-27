import type { OpenAtLoginState } from "@taskflow/shared";
import type { App } from "electron";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { dirname, join } from "path";

interface LoginItemDeps {
    app: Pick<App, "isPackaged" | "getLoginItemSettings" | "setLoginItemSettings">;
    platform: NodeJS.Platform;
    env: Readonly<Record<string, string | undefined>>;
    home: string;
    execPath: string;
}

interface LoginItem {
    /** Null where the app can't be opened at login: a development build. */
    get(): OpenAtLoginState | null;
    /** Returns what the system made of it. */
    set(enabled: boolean): OpenAtLoginState | null;
    /**
     * Points an existing Linux entry at the app's file, which gets another name with an update.
     * Synchronous, because an update can be installed while the app quits.
     */
    follow(executable?: string): void;
}

function isMissing(error: unknown): boolean {
    return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/** A quoted `Exec` argument: escaped for the quotes, then for the file, with `%` kept literal. */
function execArgument(path: string): string {
    const quoted = path.replace(/["`$\\]/g, "\\$&");
    return `"${quoted.replace(/\\/g, "\\\\").replace(/%/g, "%%")}"`;
}

/** How startup managers turn an entry off without deleting it. */
const TURNED_OFF = /^(?:Hidden=true|X-GNOME-Autostart-enabled=false)\s*$/m;

function autostartEntry(executable: string): string {
    return [
        "[Desktop Entry]",
        "Type=Application",
        "Name=Taskflow",
        `Exec=${execArgument(executable)}`,
        "Terminal=false",
        "",
    ].join("\n");
}

/** Opens the app when the owner logs in. The system holds the setting, so nothing else stores it. */
function createLoginItem({ app, platform, env, home, execPath }: LoginItemDeps): LoginItem {
    // An AppImage and a portable Windows build run from a copy that goes away with the app.
    const executable = env.APPIMAGE ?? env.PORTABLE_EXECUTABLE_FILE ?? execPath;
    const entryFile = join(
        env.XDG_CONFIG_HOME || join(home, ".config"),
        "autostart",
        "taskflow.desktop",
    );

    function readEntry(): string | null {
        try {
            return readFileSync(entryFile, "utf-8");
        } catch (error) {
            if (isMissing(error)) return null;
            throw error;
        }
    }

    function get(): OpenAtLoginState | null {
        if (!app.isPackaged) return null;
        // Electron has no login items on Linux.
        if (platform === "linux") {
            const entry = readEntry();
            return entry === null || TURNED_OFF.test(entry) ? "off" : "on";
        }
        if (platform === "win32") {
            // `openAtLogin` stays true when the owner turned the app off in Task Manager.
            return app.getLoginItemSettings({ path: executable }).executableWillLaunchAtLogin
                ? "on"
                : "off";
        }
        const { openAtLogin, status } = app.getLoginItemSettings();
        if (status === "requires-approval") return "needs-approval";
        return openAtLogin ? "on" : "off";
    }

    return {
        get,
        set(enabled) {
            if (!app.isPackaged) return null;
            if (platform !== "linux") {
                app.setLoginItemSettings({
                    openAtLogin: enabled,
                    ...(platform === "win32" ? { path: executable } : {}),
                });
            } else if (enabled) {
                mkdirSync(dirname(entryFile), { recursive: true });
                writeFileSync(entryFile, autostartEntry(executable));
            } else {
                rmSync(entryFile, { force: true });
            }
            return get();
        },
        follow(file = executable) {
            if (!app.isPackaged || platform !== "linux") return;
            try {
                const entry = readEntry();
                // Only this line: the rest can hold what a startup manager added.
                const next = entry?.replace(/^Exec=.*$/m, () => `Exec=${execArgument(file)}`);
                if (next !== undefined && next !== entry) writeFileSync(entryFile, next);
            } catch (error) {
                console.warn("Couldn't update the autostart entry:", error);
            }
        },
    };
}

export { createLoginItem };
export type { LoginItem };
