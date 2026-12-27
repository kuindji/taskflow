import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { LoginItemSettings, LoginItemSettingsOptions, Settings } from "electron";
import { mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { createLoginItem } from "./login-item";

let home: string;
beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "taskflow-login-item-"));
});
afterEach(() => rm(home, { recursive: true, force: true }));

function setup(
    platform: NodeJS.Platform,
    {
        settings = {},
        env = {},
        isPackaged = true,
    }: {
        settings?: Partial<LoginItemSettings>;
        env?: Record<string, string>;
        isPackaged?: boolean;
    } = {},
) {
    const written: Settings[] = [];
    const asked: (LoginItemSettingsOptions | undefined)[] = [];
    const item = createLoginItem({
        app: {
            isPackaged,
            getLoginItemSettings: (options) => {
                asked.push(options);
                return {
                    openAtLogin: false,
                    wasOpenedAtLogin: false,
                    status: "not-registered",
                    executableWillLaunchAtLogin: false,
                    launchItems: [],
                    ...settings,
                };
            },
            setLoginItemSettings: (next) => void written.push(next),
        },
        platform,
        env,
        home,
        execPath: "/opt/taskflow",
    });
    return { item, written, asked };
}

test("a development build has no such setting", () => {
    const { item, written } = setup("darwin", { isPackaged: false });
    expect(item.get()).toBeNull();
    expect(item.set(true)).toBeNull();
    expect(written).toEqual([]);
});

describe("macOS", () => {
    test("reads and writes the system's login item", () => {
        expect(setup("darwin").item.get()).toBe("off");
        const { item, written } = setup("darwin", {
            settings: { openAtLogin: true, status: "enabled" },
        });
        expect(item.set(true)).toBe("on");
        expect(written).toEqual([{ openAtLogin: true }]);
    });

    test("says when the owner has to allow it in System Settings", () => {
        const { item } = setup("darwin", { settings: { status: "requires-approval" } });
        expect(item.set(true)).toBe("needs-approval");
    });
});

describe("Windows", () => {
    test("an app turned off in Task Manager is off", () => {
        const { item } = setup("win32", { settings: { openAtLogin: true } });
        expect(item.get()).toBe("off");
    });

    test("a portable build opens from its own file, not its extracted copy", () => {
        const path = "C:\\Taskflow-Portable.exe";
        const { item, written, asked } = setup("win32", {
            settings: { executableWillLaunchAtLogin: true },
            env: { PORTABLE_EXECUTABLE_FILE: path },
        });
        expect(item.set(true)).toBe("on");
        expect(written).toEqual([{ openAtLogin: true, path }]);
        expect(asked).toEqual([{ path }]);
    });
});

describe("Linux", () => {
    const entryFile = () => join(home, ".config/autostart/taskflow.desktop");
    const entry = () => readFile(entryFile(), "utf-8");

    test("adds and removes an autostart entry", async () => {
        const { item } = setup("linux", {
            env: { APPIMAGE: "/home/me/100% $new/Taskflow.AppImage" },
        });
        expect(item.get()).toBe("off");
        expect(item.set(true)).toBe("on");
        expect(await entry()).toContain('Exec="/home/me/100%% \\\\$new/Taskflow.AppImage"\n');
        expect(item.set(false)).toBe("off");
        expect(item.set(false)).toBe("off");
    });

    test("follows an AppImage that an update renamed, and adds nothing when off", async () => {
        const { item } = setup("linux", { env: { APPIMAGE: "/a/Taskflow-1.AppImage" } });
        item.follow("/a/Taskflow-2.AppImage");
        expect(item.get()).toBe("off");

        item.set(true);
        item.follow("/a/$&/Taskflow-2.AppImage");
        expect(await entry()).toContain('Exec="/a/\\\\$&/Taskflow-2.AppImage"\n');
        setup("linux", { env: { APPIMAGE: "/a/Taskflow-3.AppImage" } }).item.follow();
        expect(await entry()).toContain('Exec="/a/Taskflow-3.AppImage"\n');
    });

    test("an entry turned off by a startup manager is off, and stays so until switched on", async () => {
        const { item } = setup("linux");
        for (const mark of ["Hidden=true", "X-GNOME-Autostart-enabled=false"]) {
            item.set(true);
            await writeFile(entryFile(), `${await entry()}${mark}\n`);
            item.follow("/a/new");
            expect(await entry()).toContain('Exec="/a/new"\n');
            expect(item.get()).toBe("off");
            expect(item.set(true)).toBe("on");
        }
    });

    test("uses XDG_CONFIG_HOME, and an unreadable place is an error, not off", async () => {
        const file = join(home, "file");
        await writeFile(file, "");
        const { item } = setup("linux", { env: { XDG_CONFIG_HOME: file } });
        expect(() => item.get()).toThrow();
        expect(() => item.follow()).not.toThrow();
    });
});
