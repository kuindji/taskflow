import { afterEach, expect, mock, test } from "bun:test";
import type { ClosedChatOwner } from "@taskflow/mobile-core";
import type { SdkTransport } from "@taskflow/session-ui/core";
import type { ClosedChat } from "@taskflow/shared";

import type { ConnectionContextValue } from "../connection/useConnection";
import { act, createElement, createRoot } from "../lib/test-react";

const appState = { currentState: "active", listeners: new Set<() => void>() };
await mock.module("react-native", () => ({
    AppState: {
        get currentState() {
            return appState.currentState;
        },
        addEventListener: (_type: string, listener: () => void) => {
            appState.listeners.add(listener);
            return { remove: () => appState.listeners.delete(listener) };
        },
    },
}));
let socketUp = true;
await mock.module("../connection/useSocketUp", () => ({ useSocketUp: () => socketUp }));

const { ConnectionContext } = await import("../connection/useConnection");
const { useClosedChats } = await import("./useClosedChats");

const chat = (id: string): ClosedChat => ({
    id,
    type: "claude",
    mode: "sdk",
    label: id,
    createdAt: "2026-12-22T10:00:00Z",
    closedAt: "2026-12-22T11:00:00Z",
    restorable: true,
});

/** A machine whose list requests the test answers itself. */
function machine() {
    const requests: { owner: unknown; answer: (...ids: string[]) => void }[] = [];
    const transport: SdkTransport = {
        sendRequest: <TRes,>(_type: string, owner: unknown) =>
            new Promise<TRes>((resolve) => {
                requests.push({
                    owner,
                    answer: (...ids) => resolve({ chats: ids.map(chat) } as TRes),
                });
            }),
        subscribeEvents: () => () => {},
    };
    return { transport, requests };
}

function Probe({ owner }: { owner: ClosedChatOwner }) {
    const { state, online } = useClosedChats(owner);
    const what = state.kind === "ready" ? state.chats.map((c) => c.id).join() : state.kind;
    return `${online ? "" : "offline "}${what}`;
}

const container = document.createElement("div");
const root = createRoot(container);
async function render(owner: ClosedChatOwner, transport: SdkTransport, readyEpoch = 1) {
    const connection = { transport, readyEpoch } as unknown as ConnectionContextValue;
    await act(async () => {
        root.render(
            createElement(
                ConnectionContext.Provider,
                { value: connection },
                createElement(Probe, { owner }),
            ),
        );
    });
}
const settle = (run: () => void) =>
    act(async () => {
        run();
        await Promise.resolve();
    });

afterEach(async () => {
    socketUp = true;
    await act(async () => root.render(null));
});

test("shows each owner's own chats, whichever answer comes last", async () => {
    const { transport, requests } = machine();
    await render({ taskId: "t1" }, transport);
    await render({ taskId: "t2" }, transport);
    expect(requests.map((r) => r.owner)).toEqual([{ taskId: "t1" }, { taskId: "t2" }]);
    await settle(() => requests[1]?.answer("two"));
    await settle(() => requests[0]?.answer("one"));
    expect(container.textContent).toBe("two");
});

test("another machine starts empty and ignores the first one's answer", async () => {
    const [first, second] = [machine(), machine()];
    await render({ taskId: "t1" }, first.transport);
    await settle(() => first.requests[0]?.answer("old"));
    expect(container.textContent).toBe("old");
    await render({ taskId: "t1" }, second.transport, 2);
    expect(container.textContent).toBe("loading");
    expect(second.requests).toHaveLength(1);
});

test("asks again on a new connection and on return to the app, not on every render", async () => {
    const { transport, requests } = machine();
    await render({ projectId: "p1" }, transport);
    await render({ projectId: "p1" }, transport);
    expect(requests).toHaveLength(1);

    await render({ projectId: "p1" }, transport, 2);
    expect(requests).toHaveLength(2);

    for (const next of ["background", "active"]) {
        await settle(() => {
            appState.currentState = next;
            for (const listener of appState.listeners) listener();
        });
    }
    expect(requests).toHaveLength(3);
});

test("waits for the connection before it asks", async () => {
    const { transport, requests } = machine();
    socketUp = false;
    await render({ taskId: "t1" }, transport);
    expect(requests).toHaveLength(0);
    expect(container.textContent).toBe("offline loading");
    socketUp = true;
    await render({ taskId: "t1" }, transport);
    expect(requests).toHaveLength(1);
});
