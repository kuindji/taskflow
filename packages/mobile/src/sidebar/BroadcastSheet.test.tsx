import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import type { SdkTransport } from "@taskflow/session-ui/core";
import {
    BROADCAST_UNAVAILABLE_TEXT,
    bundledThemes,
    MSG,
    type SdkBroadcastPayload,
    type SdkBroadcastResponse,
} from "@taskflow/shared";

import type { ConnectionContextValue } from "../connection/useConnection";
import { act, createElement, createRoot } from "../lib/test-react";
import { buildMobileTheme } from "../lib/theme-build";
import { workspaceTarget } from "../navigation/workspace-target";

const Box = (props: { children?: ReactNode }) => createElement("div", null, props.children);

/** The mounted text field's handler: what typing on the phone calls. */
let changeText: ((text: string) => void) | undefined;

await mock.module("react-native", () => ({
    Modal: (props: { visible: boolean; children?: ReactNode }) =>
        props.visible ? createElement("div", null, props.children) : null,
    ScrollView: Box,
    StyleSheet: { create: <T,>(styles: T): T => styles, hairlineWidth: 1 },
    View: Box,
}));
await mock.module("react-native-safe-area-context", () => ({ SafeAreaView: Box }));
await mock.module("../ui/AppText", () => ({ AppText: Box }));
await mock.module("../ui/Button", () => ({
    Button: (props: { label: string; disabled?: boolean; onPress: () => void }) =>
        createElement(
            "button",
            { type: "button", disabled: props.disabled, onClick: props.onPress },
            props.label,
        ),
}));
await mock.module("../ui/Field", () => ({
    Field: (props: { value: string; onChangeText: (text: string) => void }) => {
        changeText = props.onChangeText;
        return createElement("textarea", { value: props.value, readOnly: true });
    },
}));
await mock.module("../ui/SheetChrome", () => ({
    SheetHeader: (props: { onClose: () => void; closeDisabled?: boolean }) =>
        createElement(
            "button",
            { type: "button", disabled: props.closeDisabled, onClick: props.onClose },
            "Close",
        ),
}));

const { ConnectionContext } = await import("../connection/useConnection");
const { ThemeProvider } = await import("../theme/ThemeProvider");
const { BroadcastSheet } = await import("./BroadcastSheet");

const theme = buildMobileTheme(bundledThemes[0].source);
const DONE: SdkBroadcastResponse = {
    sent: 3,
    queued: 0,
    restarting: false,
    paused: [],
    failed: [],
};

let count: () => Promise<number>;
let reply: () => Promise<SdkBroadcastResponse>;
let sent: SdkBroadcastPayload[] = [];
let closed = 0;
const transport: SdkTransport = {
    sendRequest: async <TRes,>(type: string, payload: unknown) => {
        if (type === MSG.SDK_BROADCAST_TARGETS) return { count: await count() } as TRes;
        sent.push(payload as SdkBroadcastPayload);
        return (await reply()) as TRes;
    },
    subscribeEvents: () => () => {},
};

let container = document.createElement("div");
let root: ReturnType<typeof createRoot>;

async function render(open = true): Promise<void> {
    const connection = { transport } as unknown as ConnectionContextValue;
    await act(async () =>
        root.render(
            <ConnectionContext.Provider value={connection}>
                <ThemeProvider theme={theme}>
                    <BroadcastSheet
                        open={open}
                        machineLabel="Mac Studio"
                        onClose={() => (closed += 1)}
                    />
                </ThemeProvider>
            </ConnectionContext.Provider>,
        ),
    );
}

const button = (label: string): HTMLButtonElement => {
    const found = Array.from(container.querySelectorAll("button")).find(
        (el) => el.textContent === label,
    );
    if (!found) throw new Error(`No "${label}" in ${container.textContent}`);
    return found;
};
const press = (label: string) => act(async () => button(label).click());
const type = (text: string) => act(async () => changeText?.(text));

beforeEach(() => {
    container = document.createElement("div");
    root = createRoot(container);
    count = async () => 3;
    reply = async () => DONE;
    sent = [];
    closed = 0;
});
afterEach(() => {
    act(() => root.unmount());
    workspaceTarget.clear();
});

test("sends the text as it is and shows the result", async () => {
    await render();
    expect(container.textContent).toContain("To all 3 chats on Mac Studio");
    await type("  stop\nnow ");
    await press("Send");
    expect(sent.map(({ text }) => text)).toEqual(["  stop\nnow "]);
    expect(container.querySelector("textarea")).toBeNull();
    expect(container.textContent).toContain("Sent to 3 chats.");
    await press("Done");
    expect(closed).toBe(1);
});

test("starts empty when it is opened again", async () => {
    await render();
    await type("stop");
    await press("Send");
    await render(false);
    await render();
    expect(container.querySelector("textarea")?.value).toBe("");
});

test("Send needs a text and a chat", async () => {
    await render();
    expect(button("Send").disabled).toBe(true);
    await type(" \n");
    expect(button("Send").disabled).toBe(true);
    await type("stop");
    expect(button("Send").disabled).toBe(false);
});

test("with no running chats there is nothing to send to", async () => {
    count = async () => 0;
    await render();
    await type("stop");
    expect(container.textContent).toContain("No running chats on Mac Studio");
    expect(button("Send").disabled).toBe(true);
});

test("says when an older machine can't do it", async () => {
    count = () => Promise.reject(new Error("Not allowed"));
    await render();
    await type("stop");
    expect(container.textContent).toContain(BROADCAST_UNAVAILABLE_TEXT);
    expect(button("Send").disabled).toBe(true);
});

test("a retry after a lost reply is the same broadcast, an edited text is a new one", async () => {
    reply = () => Promise.reject(new Error("Connection lost"));
    await render();
    await type("stop");
    await press("Send");
    expect(container.textContent).toContain("Connection lost");
    expect(container.querySelector("textarea")?.value).toBe("stop");
    await press("Send");
    await type("stop now");
    await press("Send");
    const ids = sent.map(({ broadcastId }) => broadcastId);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
});

test("can't be closed while it is sending", async () => {
    const pending = Promise.withResolvers<SdkBroadcastResponse>();
    reply = () => pending.promise;
    await render();
    await type("stop");
    await press("Send");
    expect(button("Close").disabled).toBe(true);
    expect(button("Sending…").disabled).toBe(true);
    expect(workspaceTarget.isSheetBusy()).toBe(true);
    await act(async () => pending.resolve(DONE));
    expect(button("Close").disabled).toBe(false);
    expect(workspaceTarget.isSheetBusy()).toBe(false);
});

test("keeps the sheet marked busy after a failed send awaiting retry, and clears on close", async () => {
    reply = () => Promise.reject(new Error("Connection lost"));
    await render();
    expect(workspaceTarget.isSheetBusy()).toBe(false);
    await type("stop");
    await press("Send");
    expect(workspaceTarget.isSheetBusy()).toBe(true);
    await render(false);
    expect(workspaceTarget.isSheetBusy()).toBe(false);
});
