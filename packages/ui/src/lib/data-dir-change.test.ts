import { afterEach, beforeEach, expect, test } from "bun:test";
import { MSG } from "@taskflow/shared";
import { useDialogStore } from "@/stores/dialog-store";
import { isCovered, useRestartStore } from "@/stores/restart-store";
import { resetBackend } from "@/stores/store-reset";
import { closeConnection, openConnection, setPrimary } from "./connection-registry";
import { changeDataDir } from "./data-dir-change";
import { composerImages } from "./draft-images";
import { startDraftPersistence } from "./draft-persistence";
import { createFakeImageDb } from "./fake-image-db";
import { startTestServer, type TestServer } from "./test-ws-server";

const BACKEND = "data-dir";

let server: TestServer;
let answer: Record<string, unknown> | Error = {};
let disk = createFakeImageDb();
let stop: () => void = () => {};

const covered = () => isCovered(useRestartStore.getState());
const changes = () =>
    server.received.filter(({ type }) => type === MSG.SETTINGS_UPDATE_DATA_DIR).length;

/** As the dialog does it. */
function answerDialog(agreed: boolean): void {
    const { resolve, dismiss } = useDialogStore.getState();
    resolve?.(agreed);
    dismiss();
}

async function until(done: () => boolean): Promise<void> {
    for (let i = 0; i < 200 && !done(); i++) await Bun.sleep(5);
    expect(done()).toBe(true);
}

/** Attaches an image whose write waits for the returned function. */
function attachPausedImage(): () => void {
    const resume = disk.pause();
    composerImages("local:s1").add("draft", [new File(["x"], "a.png", { type: "image/png" })]);
    return resume;
}

beforeEach(async () => {
    server = startTestServer(BACKEND, (type) => {
        if (type !== MSG.SETTINGS_UPDATE_DATA_DIR) return {};
        if (answer instanceof Error) return answer;
        return { dataDir: "/new", baseDir: "/base", isDefault: false, ...answer };
    });
    await openConnection(BACKEND, server.origin);
    setPrimary(BACKEND);
    disk = createFakeImageDb();
    stop = startDraftPersistence({ imageDb: disk.db });
});

afterEach(() => {
    composerImages("local:s1").remove(
        composerImages("local:s1")
            .list("draft")
            .map(({ id }) => id),
    );
    stop();
    useRestartStore.setState({ changingDataDir: false });
    closeConnection(BACKEND, "detach");
    resetBackend(BACKEND);
    server.stop();
});

test("the window is covered until the relaunch, and the change waits for the images", async () => {
    answer = { restarting: true };
    const resume = attachPausedImage();
    const change = changeDataDir("/new");
    expect(covered()).toBe(true);
    await Bun.sleep(30);
    expect(changes()).toBe(0);
    resume();
    expect(await change).toMatchObject({ dataDir: "/new", restarting: true });
    expect(disk.names()).toEqual(["a.png"]);
    expect(covered()).toBe(true);
});

test("an image that isn't stored in time: asks first, and Cancel sends nothing", async () => {
    answer = { restarting: true };
    const resume = attachPausedImage();
    const change = changeDataDir("/new", undefined, { draftLimitMs: 10 });
    await until(() => useDialogStore.getState().open);
    const { description, confirmLabel, cancelLabel } = useDialogStore.getState();
    expect(description).toBe("Some unsent messages couldn't be saved and will be lost.");
    expect([confirmLabel, cancelLabel]).toEqual(["Change anyway", "Cancel"]);
    // Otherwise the question couldn't be answered.
    expect(covered()).toBe(false);
    answerDialog(false);
    expect(await change).toBeNull();
    expect(changes()).toBe(0);
    expect(covered()).toBe(false);
    resume();
});

test("Change anyway sends it under the cover", async () => {
    answer = { restarting: true };
    const resume = attachPausedImage();
    const change = changeDataDir("/new", "adopt", { draftLimitMs: 10 });
    await until(() => useDialogStore.getState().open);
    answerDialog(true);
    expect(await change).toMatchObject({ restarting: true });
    expect(changes()).toBe(1);
    expect(covered()).toBe(true);
    resume();
});

test("the cover comes down when the change fails or needs a choice", async () => {
    answer = { conflict: true };
    expect(await changeDataDir("/new")).toMatchObject({ conflict: true });
    expect(covered()).toBe(false);
    answer = new Error("Cannot change the data folder while a flow is running.");
    expect(
        await changeDataDir("/new").then(
            () => "changed",
            (error: unknown) => String(error),
        ),
    ).toContain("a flow is running");
    expect(covered()).toBe(false);
});
