import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
    BROADCAST_UNAVAILABLE_TEXT,
    MSG,
    type SdkBroadcastPayload,
    type SdkBroadcastResponse,
} from "@taskflow/shared";
import { setPrimary } from "@/lib/connection-registry";
import { useBackendStore, type MachineState } from "@/stores/backend-store";
import { useUIStore } from "@/stores/ui-store";

// @ts-expect-error react act env flag, no upstream type for this global
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let count: () => Promise<number>;
let reply: () => Promise<SdkBroadcastResponse>;
let sent: { backendId: string; payload: SdkBroadcastPayload }[] = [];

await mock.module("@/lib/sdk-transport", () => ({
    desktopSdkTransport: (backendId: string) => transports[backendId],
}));
const transportFor = (backendId: string) => ({
    async sendRequest(type: string, payload: SdkBroadcastPayload) {
        if (type === MSG.SDK_BROADCAST_TARGETS) return { count: await count() };
        sent.push({ backendId, payload });
        return reply();
    },
});
const transports: Record<string, ReturnType<typeof transportFor>> = {
    local: transportFor("local"),
    studio: transportFor("studio"),
};
const { BroadcastDialog } = await import("./BroadcastDialog");

const row = (id: string): MachineState => ({
    id,
    displayName: id === "local" ? "This machine" : "Mac Studio",
    host: "",
    instanceId: "main",
    state: "attached",
    isLocal: id === "local",
    keepAttached: true,
});
const DONE: SdkBroadcastResponse = {
    sent: 3,
    queued: 0,
    restarting: false,
    paused: [],
    failed: [],
};

let cleanup = () => {};

beforeEach(() => {
    count = async () => 3;
    reply = async () => DONE;
    sent = [];
});

afterEach(() => {
    cleanup();
    act(() => {
        useUIStore.setState({ broadcastOpen: false });
        useBackendStore.setState({ machines: [], primaryId: null });
    });
});

async function open(primaryId = "local"): Promise<void> {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    cleanup = () => {
        act(() => root.unmount());
        container.remove();
    };
    await act(async () => {
        setPrimary(primaryId);
        useBackendStore.setState({ machines: [row(primaryId)], primaryId });
        useUIStore.setState({ broadcastOpen: true });
        root.render(<BroadcastDialog />);
    });
}

const dialog = () => document.querySelector<HTMLElement>('[data-slot="dialog-content"]');
const field = () => document.querySelector<HTMLTextAreaElement>("textarea");
const button = (name: string) =>
    [...document.querySelectorAll("button")].find((el) => el.textContent === name);

async function type(text: string): Promise<void> {
    const element = field();
    if (!element) throw new Error("no text field");
    await act(async () => {
        const { set } =
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value") ?? {};
        set?.call(element, text);
        element.dispatchEvent(new Event("input", { bubbles: true }));
    });
}

async function press(name: string): Promise<void> {
    const target = button(name);
    if (!target) throw new Error(`no button ${name}`);
    await act(async () => target.click());
}

test("sends the text as it is to the machine the window works as, and shows the result", async () => {
    await open("studio");
    expect(dialog()?.textContent).toContain("To all 3 chats on Mac Studio");
    await type("  stop\nnow ");
    await press("Send");
    expect(sent).toHaveLength(1);
    expect(sent[0].backendId).toBe("studio");
    expect(sent[0].payload.text).toBe("  stop\nnow ");
    expect(field()).toBeNull();
    expect(dialog()?.textContent).toContain("Sent to 3 chats.");
    await press("Done");
    expect(useUIStore.getState().broadcastOpen).toBe(false);
});

test("Send needs a text, a chat and a single machine", async () => {
    await open();
    expect(dialog()?.textContent).toContain("To all 3 chats on this machine");
    expect(button("Send")?.disabled).toBe(true);
    await type(" \n");
    expect(button("Send")?.disabled).toBe(true);
    await type("stop");
    expect(button("Send")?.disabled).toBe(false);

    await act(async () => {
        useBackendStore.setState({ machines: [row("local"), row("studio")] });
    });
    expect(button("Send")?.disabled).toBe(true);
    expect(dialog()?.textContent).toContain("Several machines are attached.");
});

test("with no running chats there is nothing to send to", async () => {
    count = async () => 0;
    await open();
    await type("stop");
    expect(dialog()?.textContent).toContain("No running chats on this machine");
    expect(button("Send")?.disabled).toBe(true);
});

test("says when the machine can't tell its chats", async () => {
    count = () => Promise.reject(new Error("No handler"));
    await open();
    await type("stop");
    expect(dialog()?.textContent).toContain(BROADCAST_UNAVAILABLE_TEXT);
    expect(button("Send")?.disabled).toBe(true);
});

test("a retry after a lost reply is the same broadcast, an edited text is a new one", async () => {
    reply = () => Promise.reject(new Error("Connection lost"));
    await open();
    await type("stop");
    await press("Send");
    expect(dialog()?.textContent).toContain("Connection lost");
    expect(field()?.value).toBe("stop");
    await press("Send");
    await type("stop now");
    await press("Send");
    const ids = sent.map(({ payload }) => payload.broadcastId);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
});

test("stays open while it is sending", async () => {
    const pending = Promise.withResolvers<SdkBroadcastResponse>();
    reply = () => pending.promise;
    await open();
    await type("stop");
    await press("Send");
    const escape = () =>
        act(async () => {
            document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        });
    await escape();
    expect(useUIStore.getState().broadcastOpen).toBe(true);
    expect(button("Cancel")?.disabled).toBe(true);
    await act(async () => pending.resolve(DONE));
    await escape();
    expect(useUIStore.getState().broadcastOpen).toBe(false);
});
