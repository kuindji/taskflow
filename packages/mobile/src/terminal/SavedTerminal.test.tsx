import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ConnectionLostError, type MobileSessionOwner } from "@taskflow/mobile-core";
import type { SdkTransport } from "@taskflow/session-ui/core";
import { bundledThemes, MSG, type SessionHistoryPayload, type SessionRef } from "@taskflow/shared";

import type { ConnectionContextValue } from "../connection/useConnection";
import { act, createRoot } from "../lib/test-react";
import { buildMobileTheme } from "../lib/theme-build";
import { device, resetDevice } from "./test-terminal";

const { ConnectionContext } = await import("../connection/useConnection");
const { ThemeProvider } = await import("../theme/ThemeProvider");
const { SavedTerminal } = await import("./SavedTerminal");

const theme = buildMobileTheme(bundledThemes[0].source);
const session: SessionRef = {
    id: "s1",
    type: "claude",
    label: "Claude",
    createdAt: "2026-12-23T00:00:00Z",
    mode: "cli",
    state: "interrupted",
    nativeSessionId: "n1",
};

let requests: {
    type: string;
    payload: SessionHistoryPayload;
    answer: (data: string) => void;
    fail: (error: Error) => void;
}[] = [];
const transport: SdkTransport = {
    sendRequest: <TRes,>(type: string, payload: unknown) =>
        new Promise<TRes>((resolve, reject) => {
            requests.push({
                type,
                payload: payload as SessionHistoryPayload,
                answer: (data) => resolve({ data, lastSequence: 1 } as TRes),
                fail: reject,
            });
        }),
    subscribeEvents: () => () => {},
};

let container = document.createElement("div");
let root: ReturnType<typeof createRoot>;
let resumed: unknown[] = [];
let closed = 0;

async function render(
    options: {
        epoch?: number;
        supported?: boolean;
        error?: string;
        session?: SessionRef;
        owner?: MobileSessionOwner;
    } = {},
): Promise<void> {
    const connection = {
        backendId: "b1",
        transport,
        readyEpoch: options.epoch ?? 1,
        terminalsSupported: options.supported ?? true,
        platform: "darwin",
    } as unknown as ConnectionContextValue;
    await act(async () => {
        root.render(
            <ConnectionContext.Provider value={connection}>
                <ThemeProvider theme={theme}>
                    <SavedTerminal
                        session={options.session ?? session}
                        owner={options.owner ?? { taskId: "t1" }}
                        transport={transport}
                        topInset={100}
                        topInsetReady
                        resuming={false}
                        error={options.error ?? null}
                        onResume={(launch) => resumed.push(launch)}
                        onClose={() => {
                            closed += 1;
                        }}
                    />
                </ThemeProvider>
            </ConnectionContext.Provider>,
        );
    });
    await settle();
}

const settle = () =>
    act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
const resize = async (cols: number, rows: number, wait = 0) => {
    await act(async () => {
        device.view?.onSize({ cols, rows });
        await new Promise((resolve) => setTimeout(resolve, wait));
    });
};
const answer = async (index: number, data: string) => {
    requests[index]?.answer(data);
    await settle();
};
const press = async (label: string) => {
    const found = container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
    if (!found) throw new Error(`No "${label}" button`);
    await act(async () => found.click());
    await settle();
};

beforeEach(() => {
    container = document.createElement("div");
    root = createRoot(container);
    resetDevice();
    requests = [];
    resumed = [];
    closed = 0;
});
afterEach(() => act(() => root.unmount()));

describe("SavedTerminal", () => {
    test("shows the saved output at the width of this device, read-only", async () => {
        await render();
        expect(requests).toEqual([]);
        await resize(54, 30);
        expect(requests.map(({ type, payload }) => ({ type, payload }))).toEqual([
            {
                type: MSG.SESSION_HISTORY,
                payload: { sessionId: "s1", taskId: "t1", fit: { cols: 54, rows: 30 } },
            },
        ]);
        await answer(0, "old output");
        expect(device.viewCalls).toEqual(["grid 54x30", "reset old output"]);
        expect(device.view?.readOnly).toBe(true);
    });

    test("asks for a master terminal's output as master", async () => {
        await render({ owner: { master: true } });
        await resize(54, 30);
        expect(requests[0]?.payload).toEqual({
            sessionId: "s1",
            master: true,
            fit: { cols: 54, rows: 30 },
        });
    });

    test("rotating asks again, and an answer for the old width is dropped", async () => {
        await render();
        await resize(54, 30);
        await resize(110, 14, 250);
        expect(requests.map(({ payload }) => payload.fit?.cols)).toEqual([54, 110]);
        await answer(1, "wide");
        await answer(0, "narrow");
        expect(device.viewCalls).toEqual(["grid 110x14", "reset wide"]);
    });

    test("says why the output couldn't be loaded and tries again", async () => {
        await render();
        await resize(54, 30);
        requests[0]?.fail(new Error("Disk full"));
        await settle();
        expect(container.textContent).toContain("Disk full");
        await press("Try again");
        expect(container.textContent).not.toContain("Disk full");
        await answer(1, "old output");
        expect(device.viewCalls.at(-1)).toBe("reset old output");
    });

    test("asks once more on the next connection when the last one broke, else keeps what it has", async () => {
        await render();
        await resize(54, 30);
        requests[0]?.fail(new ConnectionLostError("gone"));
        await settle();
        expect(container.textContent).not.toContain("gone");
        await render({ epoch: 0 });
        expect(requests).toHaveLength(1);
        await render({ epoch: 2 });
        expect(requests).toHaveLength(2);
        await answer(1, "old output");
        await render({ epoch: 3 });
        expect(requests).toHaveLength(2);
    });

    test("Resume starts it at this device's size and colours; Close closes it", async () => {
        await render({ error: "Session not found" });
        expect(container.textContent).toContain("Session not found");
        await resize(54, 30);
        await press("Resume");
        expect(resumed).toEqual([{ cols: 54, rows: 30, terminalColors: theme.terminal }]);
        await press("Close");
        expect(closed).toBe(1);
    });

    test("a shell can only be closed", async () => {
        await render({
            session: { ...session, type: "shell", label: "zsh", nativeSessionId: undefined },
        });
        expect(container.querySelector('[aria-label="Resume"]')).toBeNull();
        expect(container.textContent).toContain("zsh stopped when the backend restarted");
    });

    test("a machine without terminals is asked for nothing", async () => {
        await render({ supported: false });
        expect(container.textContent).toBe(
            "Update Taskflow on this machine to open terminals here.",
        );
        expect(requests).toEqual([]);
    });
});
