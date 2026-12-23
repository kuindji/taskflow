import { expect, test } from "bun:test";
import { relaunchOptions, UPDATE_INSTALL_FAILED_ARG } from "./relaunch-options";

test("keeps the arguments the app was started with", () => {
    expect(relaunchOptions(["/electron", ".", "--foo"], {}, false)).toEqual({
        args: [".", "--foo"],
    });
});

test("tells the next start about a failed install, and only that one", () => {
    const { args } = relaunchOptions(["/electron", "."], {}, true);
    expect(args).toEqual([".", UPDATE_INSTALL_FAILED_ARG]);
    expect(relaunchOptions(["/electron", ...args], {}, true).args).toEqual(args);
    expect(relaunchOptions(["/electron", ...args], {}, false).args).toEqual(["."]);
});

test("an AppImage starts from its file, because its mount goes away with the app", () => {
    const env = { APPIMAGE: "/home/me/Taskflow.AppImage" };
    expect(relaunchOptions(["/tmp/.mount_x/taskflow"], env, false)).toEqual({
        args: [],
        execPath: "/home/me/Taskflow.AppImage",
    });
});

test("a portable Windows build starts from its file, because its extracted copy goes away", () => {
    const env = { PORTABLE_EXECUTABLE_FILE: "C:\\Taskflow-Portable.exe" };
    expect(relaunchOptions(["C:\\Temp\\x\\Taskflow.exe"], env, false)).toEqual({
        args: [],
        execPath: "C:\\Taskflow-Portable.exe",
    });
});
