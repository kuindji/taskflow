import { afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MSG, type ClaudeSdkInfo } from "@taskflow/shared";
import { notifyBackendReady } from "@/lib/backend-ready";
import { closeConnection, openConnection, sendRequest } from "@/lib/connection-registry";
import { startTestServer, type TestServer } from "@/lib/test-ws-server";
import { ClaudeSdkRow } from "./ClaudeSdkRow";

const FOLLOWED: ClaudeSdkInfo = { version: "0.3.360", builtIn: false };
const BUILT_IN: ClaudeSdkInfo = { version: "0.3.355", builtIn: true };
const FOLLOWED_HINT = "SDK sessions use version 0.3.360, matched to your Claude CLI.";
const BUILT_IN_HINT = "SDK sessions use the built-in version 0.3.355.";
const NEW = "claude-sdk-new";
const OLD = "claude-sdk-old";

let answer: () => unknown;
let servers: { new: TestServer; old: TestServer };
let root: Root;
let container: HTMLDivElement;
let changes: boolean[];

beforeAll(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

beforeEach(async () => {
    answer = () => FOLLOWED;
    changes = [];
    servers = {
        new: startTestServer(NEW, (type) => (type === MSG.CLAUDE_SDK_INFO ? answer() : {})),
        old: startTestServer(OLD, (type) =>
            type === MSG.CLAUDE_SDK_INFO ? new Error("Unknown message type") : {},
        ),
    };
    await Promise.all([
        openConnection(NEW, servers.new.origin),
        openConnection(OLD, servers.old.origin),
    ]);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
    for (const id of [NEW, OLD]) closeConnection(id, "detach");
    servers.new.stop();
    servers.old.stop();
});

/** Answers arrive in order: after this one, everything asked before is handled. */
async function settle(backendId: string): Promise<void> {
    await act(async () => {
        await sendRequest(backendId, "marker", {});
    });
}

async function render(backendId: string | null, value = false): Promise<void> {
    act(() => {
        root.render(
            <ClaudeSdkRow
                backendId={backendId}
                value={value}
                onChange={(next) => changes.push(next)}
            />,
        );
    });
    if (backendId) await settle(backendId);
}

const theSwitch = () => container.querySelector<HTMLElement>('[role="switch"]');

async function hint(): Promise<string | null> {
    const icon = container.querySelector("svg");
    // Async, because the tooltip finds its place after it opens.
    const mouse = (type: string) =>
        act(async () => {
            icon?.dispatchEvent(new MouseEvent(type, { bubbles: true, relatedTarget: null }));
            await Promise.resolve();
        });
    await mouse("mouseover");
    const text = document.body.textContent;
    await mouse("mouseout");
    return text;
}

test("the switch changes the setting", async () => {
    await render(NEW);
    expect(container.textContent).toContain("Use built-in SDK");
    expect(theSwitch()?.getAttribute("aria-checked")).toBe("false");
    act(() => theSwitch()?.click());
    expect(changes).toEqual([true]);
    await render(NEW, true);
    expect(theSwitch()?.getAttribute("aria-checked")).toBe("true");
});

test("the hint names the version, also after a broadcast", async () => {
    await render(NEW);
    expect(await hint()).toContain(FOLLOWED_HINT);
    servers.new.broadcast(MSG.CLAUDE_SDK_INFO, BUILT_IN);
    await settle(NEW);
    expect(await hint()).toContain(BUILT_IN_HINT);
});

test("another backend's broadcast changes nothing", async () => {
    await render(NEW);
    servers.old.broadcast(MSG.CLAUDE_SDK_INFO, BUILT_IN);
    await settle(OLD);
    expect(await hint()).toContain(FOLLOWED_HINT);
});

test("a broadcast wins over the answer to an older question", async () => {
    const held = Promise.withResolvers<ClaudeSdkInfo>();
    answer = () => held.promise;
    await render(NEW);
    expect(theSwitch()).toBeNull();
    servers.new.broadcast(MSG.CLAUDE_SDK_INFO, BUILT_IN);
    await settle(NEW);
    held.resolve(FOLLOWED);
    await settle(NEW);
    expect(await hint()).toContain(BUILT_IN_HINT);
});

test("a backend that comes back is asked again", async () => {
    await render(NEW);
    answer = () => BUILT_IN;
    act(() => notifyBackendReady(NEW));
    await settle(NEW);
    expect(await hint()).toContain(BUILT_IN_HINT);
});

test("no row while the backend does not know the message", async () => {
    await render(OLD);
    expect(theSwitch()).toBeNull();
    await render(NEW);
    expect(theSwitch()).not.toBeNull();
    await render(OLD);
    expect(theSwitch()).toBeNull();
    await render(null);
    expect(theSwitch()).toBeNull();
});
