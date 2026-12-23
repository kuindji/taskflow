import { expect, test } from "bun:test";
import type { DesktopUpdateState } from "@taskflow/shared";
import { restartMenuItems } from "./restart-menu";
import { createInitialDesktopUpdateState } from "./update-machine";

function items(update: Partial<DesktopUpdateState>, restarting = false) {
    return restartMenuItems({ ...createInitialDesktopUpdateState(), ...update }, restarting).map(
        ({ label, enabled, action }) => [label, enabled, action],
    );
}

const READY = { status: "ready", downloadedVersion: "1.1.0", canRetry: true } as const;

test("without an update: checking for one and restarting", () => {
    expect(items({})).toEqual([
        ["Check for Updates…", true, "check"],
        ["Restart Taskflow…", true, "restart"],
    ]);
});

test("a ready update waits for the chats and hides the plain restart", () => {
    expect(items(READY)).toEqual([["Restart to Update to v1.1.0", true, "update"]]);
});

test("a failed install is repeated through the wait", () => {
    expect(items({ ...READY, errorContext: "install", message: "no" })).toEqual([
        ["Retry Update Installation", true, "update"],
    ]);
});

test("a failed download is downloaded again", () => {
    expect(
        items({
            status: "available",
            availableVersion: "1.1.0",
            errorContext: "download",
            canRetry: true,
        }),
    ).toEqual([
        ["Retry Update Download", true, "retry"],
        ["Restart Taskflow…", true, "restart"],
    ]);
});

test("a busy updater can't be used, but Taskflow can restart", () => {
    expect(items({ status: "downloading", availableVersion: "1.1.0" })).toEqual([
        ["Downloading v1.1.0…", false, "check"],
        ["Restart Taskflow…", true, "restart"],
    ]);
});

test("while waiting, one item replaces both", () => {
    for (const update of [{}, READY]) {
        expect(items(update, true)).toEqual([["Waiting to Restart…", true, "show-wait"]]);
    }
});
