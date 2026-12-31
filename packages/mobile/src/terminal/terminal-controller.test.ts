import { describe, expect, test } from "bun:test";
import { ConnectionLostError } from "@taskflow/mobile-core";
import type { SdkTransport } from "@taskflow/session-ui/core";
import {
    bundledThemes,
    MSG,
    terminalExitLine,
    type SessionSnapshotResponse,
    type SystemInfo,
    type TerminalGrid,
    type WsEvent,
} from "@taskflow/shared";

import {
    createConnectionController,
    type ConnectionClient,
    type ConnectionScope,
} from "../lib/connection-controller";
import { createTerminalController, type TerminalStatus } from "./terminal-controller";

const colors = bundledThemes[0].source.colors;
const otherColors = { ...colors, background: "#123456" };
const SIZE = { cols: 54, rows: 30 };

interface Request {
    type: string;
    payload: Record<string, unknown>;
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
}

async function flush(): Promise<void> {
    for (let i = 0; i < 40; i += 1) await Promise.resolve();
}

function snapshot(
    text: string | null,
    lastSequence = 0,
    grid: TerminalGrid & { revision: number } = { ...SIZE, revision: 1 },
): SessionSnapshotResponse {
    return {
        snapshot: text,
        lastSequence,
        cursorHidden: false,
        kittyStack: [],
        mouseEncoding: "x10",
        grid,
    };
}

/** Records what reaches the native view, in order. */
function createView() {
    const calls: string[] = [];
    let bracketed: Promise<boolean> = Promise.resolve(false);
    let broken = false;
    return {
        calls,
        setBracketed: (next: Promise<boolean>) => {
            bracketed = next;
        },
        breakIt: () => {
            broken = true;
        },
        view: {
            writeOutput: (data: string, reset: boolean) => {
                if (broken) return Promise.reject(new Error("The terminal could not be started"));
                calls.push(`${reset ? "reset" : "write"} ${data}`);
                return Promise.resolve();
            },
            setGrid: ({ cols, rows }: TerminalGrid) => {
                calls.push(`grid ${cols}x${rows}`);
                return Promise.resolve();
            },
            isBracketedPaste: () => bracketed,
        },
    };
}

function setup() {
    const requests: Request[] = [];
    const handlers = new Set<(event: WsEvent) => void>();
    const transport: SdkTransport = {
        sendRequest: <TRes>(type: string, payload: unknown) =>
            new Promise<TRes>((resolve, reject) => {
                requests.push({
                    type,
                    payload: payload as Record<string, unknown>,
                    resolve: (value) => resolve(value as TRes),
                    reject,
                });
            }),
        subscribeEvents: (handler) => {
            handlers.add(handler);
            return () => handlers.delete(handler);
        },
    };
    const statuses: TerminalStatus[] = [];
    const errors: (string | undefined)[] = [];
    const timers: (() => void)[] = [];
    const { view, ...viewState } = createView();
    const controller = createTerminalController({
        sessionId: "s1",
        transport,
        colors,
        view,
        onStatus: (status, error) => {
            statuses.push(status);
            errors.push(error);
        },
        schedule: (run) => {
            timers.push(run);
            return () => {
                const at = timers.indexOf(run);
                if (at >= 0) timers.splice(at, 1);
            };
        },
    });
    const ofType = (type: string) => requests.filter((request) => request.type === type);
    const last = (type: string): Request => {
        const request = ofType(type).at(-1);
        if (!request) throw new Error(`No ${type} was sent`);
        return request;
    };
    const emit = (type: string, payload: unknown) => {
        for (const handler of handlers) handler({ type, payload });
    };
    return {
        ...viewState,
        controller,
        requests,
        statuses,
        errors,
        timers,
        handlers,
        ofType,
        last,
        emit,
        types: () => requests.map((request) => request.type),
        inputs: () => ofType(MSG.SESSION_INPUT).map((request) => request.payload.data),
        status: () => statuses.at(-1) ?? "loading",
        output: (data: string, sequence: number) =>
            emit(MSG.TERMINAL_OUTPUT, { sessionId: "s1", data, sequence }),
        /** Shown, connected and measured. */
        open: () => {
            controller.setConnection(1);
            controller.setShown(true);
            controller.setSize(SIZE);
        },
        answer: async (text: string | null = "screen", lastSequence = 0) => {
            last(MSG.TERMINAL_ATTACH).resolve({ grid: SIZE });
            last(MSG.SESSION_SNAPSHOT).resolve(snapshot(text, lastSequence));
            await flush();
        },
        /** Lets the wait before the next snapshot request end. */
        tick: async () => {
            for (const run of timers.splice(0)) run();
            await flush();
        },
    };
}

async function openLive() {
    const h = setup();
    h.open();
    await h.answer();
    expect(h.status()).toBe("live");
    return h;
}

describe("terminal controller: opening", () => {
    test("asks for nothing until the terminal is shown, measured and connected", async () => {
        const h = setup();
        h.controller.setShown(true);
        h.controller.setConnection(1);
        expect(h.requests).toEqual([]);
        h.controller.setSize(SIZE);
        expect(h.types()).toEqual([MSG.TERMINAL_ATTACH, MSG.SESSION_SNAPSHOT]);
        expect(h.requests[0]?.payload).toEqual({ sessionId: "s1", ...SIZE, colors });
        expect(h.requests[1]?.payload).toEqual({ sessionId: "s1", scrollback: 2000 });
        expect(h.status()).toBe("loading");
        await h.answer("screen");
        expect(h.status()).toBe("live");
        expect(h.calls.filter((call) => !call.startsWith("grid"))).toEqual(["reset screen"]);
    });

    test("the grid reaches the view before the screen does", async () => {
        const h = setup();
        h.open();
        h.last(MSG.SESSION_SNAPSHOT).resolve(
            snapshot("screen", 4, { cols: 40, rows: 20, revision: 3 }),
        );
        await flush();
        h.emit(MSG.TERMINAL_GRID, {
            sessionId: "s1",
            cols: 54,
            rows: 30,
            sequence: 4,
            revision: 4,
        });
        h.output("more", 5);
        expect(h.calls).toEqual(["grid 40x20", "reset screen", "grid 54x30", "write more"]);
    });

    test("keeps output that arrives before the screen", async () => {
        const h = setup();
        h.open();
        h.output("old", 1);
        h.output("new", 2);
        await h.answer("screen", 1);
        expect(h.calls).toEqual(["grid 54x30", "reset screen", "write new"]);
    });

    test("an empty screen is asked for again, then the terminal fails", async () => {
        const h = setup();
        h.open();
        for (let i = 0; i < 3; i += 1) {
            await h.answer(null);
            expect(h.status()).toBe("loading");
            await h.tick();
        }
        expect(h.ofType(MSG.SESSION_SNAPSHOT)).toHaveLength(4);
        await h.answer(null);
        expect(h.status()).toBe("failed");
        // It isn't shown, so it must not hold the size.
        expect(h.types().at(-1)).toBe(MSG.TERMINAL_DETACH);
        expect(h.ofType(MSG.SESSION_HISTORY)).toEqual([]);
    });

    test("an attach that is refused fails, and retry starts over", async () => {
        const h = setup();
        h.open();
        h.last(MSG.TERMINAL_ATTACH).reject(new Error("This terminal isn't running"));
        await flush();
        expect(h.status()).toBe("failed");
        expect(h.errors.at(-1)).toBe("This terminal isn't running");
        h.controller.retry();
        expect(h.status()).toBe("loading");
        expect(h.ofType(MSG.TERMINAL_ATTACH)).toHaveLength(2);
        await h.answer();
        expect(h.status()).toBe("live");
    });

    test("a refused screen fails too", async () => {
        const h = setup();
        h.open();
        h.last(MSG.SESSION_SNAPSHOT).reject(new Error("no"));
        await flush();
        expect(h.status()).toBe("failed");
        expect(h.errors.at(-1)).toBe("no");
    });

    test("a view that can't draw fails", async () => {
        const h = setup();
        h.breakIt();
        h.open();
        await h.answer();
        expect(h.status()).toBe("failed");
    });
});

describe("terminal controller: size and colours", () => {
    test("a new size or new colours are told once", async () => {
        const h = await openLive();
        h.controller.setSize({ ...SIZE });
        h.controller.setSize({ cols: 54, rows: 14 });
        h.controller.setColors(otherColors);
        h.controller.setColors(otherColors);
        expect(h.ofType(MSG.TERMINAL_ATTACH).map((request) => request.payload)).toEqual([
            { sessionId: "s1", ...SIZE, colors },
            { sessionId: "s1", cols: 54, rows: 14, colors },
            { sessionId: "s1", cols: 54, rows: 14, colors: otherColors },
        ]);
        expect(h.ofType(MSG.SESSION_SNAPSHOT)).toHaveLength(1);
        h.last(MSG.TERMINAL_ATTACH).reject(new Error("Request timed out"));
        await flush();
        expect(h.status()).toBe("live");
    });
});

describe("terminal controller: hiding", () => {
    test("hiding detaches at once; showing again attaches and loads a new screen", async () => {
        const h = await openLive();
        const before = h.requests.length;
        h.controller.setShown(false);
        expect(h.types().slice(before)).toEqual([MSG.TERMINAL_DETACH]);
        h.output("unseen", 1);
        h.controller.input("x");
        expect(h.calls).toHaveLength(2);
        expect(h.inputs()).toEqual([]);

        h.controller.setShown(true);
        expect(h.types().slice(before + 1)).toEqual([MSG.TERMINAL_ATTACH, MSG.SESSION_SNAPSHOT]);
        await h.answer("again", 1);
        expect(h.calls.at(-1)).toBe("reset again");
        expect(h.status()).toBe("live");
    });

    test("a screen that arrives after hiding, or after a newer attach, writes nothing", async () => {
        const h = setup();
        h.open();
        const first = h.last(MSG.SESSION_SNAPSHOT);
        h.controller.setShown(false);
        first.resolve(snapshot("first"));
        await flush();
        expect(h.calls).toEqual([]);

        h.controller.setShown(true);
        const second = h.last(MSG.SESSION_SNAPSHOT);
        h.controller.setShown(false);
        h.controller.setShown(true);
        second.resolve(snapshot("second"));
        await flush();
        expect(h.calls).toEqual([]);
        expect(h.status()).toBe("loading");
        await h.answer("third");
        expect(h.calls.at(-1)).toBe("reset third");
    });

    test("leaving detaches and stops listening", async () => {
        const h = await openLive();
        h.controller.dispose();
        h.controller.dispose();
        expect(h.ofType(MSG.TERMINAL_DETACH)).toHaveLength(1);
        expect(h.handlers.size).toBe(0);
    });

    test("leaving detaches while the same socket is being checked after a wake", async () => {
        const h = await openLive();
        h.controller.setConnection(0);
        h.controller.dispose();
        expect(h.ofType(MSG.TERMINAL_DETACH)).toHaveLength(1);
    });
});

describe("terminal controller: connection", () => {
    test("a lost connection drops input and attaches once when it is back", async () => {
        const h = await openLive();
        h.controller.setConnection(0);
        expect(h.status()).toBe("reconnecting");
        h.controller.input("lost");
        h.controller.setConnection(2);
        h.controller.setConnection(2);
        h.controller.input("early");
        expect(h.status()).toBe("reconnecting");
        expect(h.ofType(MSG.TERMINAL_ATTACH)).toHaveLength(2);
        // A process that started meanwhile counts from the start again.
        await h.answer("back", 0);
        h.output("first", 1);
        h.controller.input("ok");
        expect(h.status()).toBe("live");
        expect(h.calls.slice(-2)).toEqual(["reset back", "write first"]);
        expect(h.inputs()).toEqual(["ok"]);
    });

    test("a wake on the same socket attaches again, and waits for the next one if that is lost", async () => {
        const h = await openLive();
        h.controller.setShown(false);
        h.controller.setShown(true);
        expect(h.ofType(MSG.TERMINAL_ATTACH)).toHaveLength(2);
        h.last(MSG.SESSION_SNAPSHOT).reject(new ConnectionLostError());
        h.last(MSG.TERMINAL_ATTACH).reject(new ConnectionLostError());
        await flush();
        expect(h.status()).toBe("reconnecting");
        h.controller.setSize({ cols: 54, rows: 20 });
        expect(h.ofType(MSG.TERMINAL_ATTACH)).toHaveLength(2);
        h.controller.setConnection(2);
        expect(h.ofType(MSG.TERMINAL_ATTACH)).toHaveLength(3);
        await h.answer();
        expect(h.status()).toBe("live");
    });

    test("nothing is sent on the app's own transport before the handshake is accepted", async () => {
        const sent: string[] = [];
        let onStatus: (status: "connected" | "reconnecting") => void = () => {};
        const reopened = new Set<() => void>();
        const client: ConnectionClient = {
            connect: () => {},
            close: () => {},
            retry: () => {},
            logout: () => Promise.resolve(true),
            getStatus: () => "connected",
            onStatusChange: (listener) => {
                onStatus = listener;
                return () => {};
            },
            onReconnect: (handler) => {
                reopened.add(handler);
                return () => reopened.delete(handler);
            },
            subscribeEvents: () => () => {},
            sendRequest: <TRes>(type: string) => {
                sent.push(type);
                const reply = type === MSG.SESSION_SNAPSHOT ? snapshot("screen") : { grid: SIZE };
                return Promise.resolve(reply as TRes);
            },
        };
        const handshakes: ((info: SystemInfo) => void)[] = [];
        let scope: ConnectionScope | null = null;
        const connection = createConnectionController({
            load: () =>
                Promise.resolve({
                    machines: [
                        {
                            id: "m1",
                            label: "m1",
                            origin: "https://m1.ts.net",
                            token: "t",
                            pairedAt: "2026-12-23T00:00:00.000Z",
                        },
                    ],
                    lastUsedId: "m1",
                }),
            save: () => Promise.resolve(),
            createClient: () => client,
            exchange: () => Promise.reject(new Error("unused")),
            attach: (next) => {
                scope = next;
                return () => {};
            },
            handshake: () => new Promise((resolve) => handshakes.push(resolve)),
            loadData: () => Promise.resolve(),
            resetStores: () => {},
            forgetMachine: () => {},
            keepPairings: () => {},
            forgetPairing: () => {},
            now: Date.now,
            schedule: () => () => {},
        });
        await connection.init();
        const transport = (scope as ConnectionScope | null)?.transport;
        if (!transport) throw new Error("no transport");
        const statuses: TerminalStatus[] = [];
        const { view } = createView();
        const controller = createTerminalController({
            sessionId: "s1",
            transport,
            colors,
            view,
            onStatus: (status) => statuses.push(status),
        });
        connection.subscribe(() => controller.setConnection(connection.getReadyEpoch()));
        controller.setShown(true);
        controller.setSize(SIZE);
        const info: SystemInfo = {
            editors: [],
            homedir: "/",
            schedulerEnabled: false,
            hostname: "m1",
            mobileProtocol: { current: 1, minSupported: 1 },
        };

        onStatus("connected");
        await flush();
        expect(sent).toEqual([]);
        handshakes[0]?.(info);
        await flush();
        expect(sent).toEqual([MSG.TERMINAL_ATTACH, MSG.SESSION_SNAPSHOT]);
        expect(statuses.at(-1)).toBe("live");

        onStatus("reconnecting");
        onStatus("connected");
        for (const handler of reopened) handler();
        await flush();
        controller.input("lost");
        expect(sent).toHaveLength(2);
        expect(statuses.at(-1)).toBe("reconnecting");
        handshakes[1]?.(info);
        await flush();
        controller.input("x");
        expect(sent.slice(2)).toEqual([
            MSG.TERMINAL_ATTACH,
            MSG.SESSION_SNAPSHOT,
            MSG.SESSION_INPUT,
        ]);
    });
});

describe("terminal controller: gaps", () => {
    test("a gap in the output reloads the screen", async () => {
        const h = await openLive();
        h.output("one", 1);
        h.output("three", 3);
        expect(h.ofType(MSG.SESSION_SNAPSHOT)).toHaveLength(2);
        h.last(MSG.SESSION_SNAPSHOT).resolve(snapshot("whole", 3));
        await flush();
        expect(h.calls.at(-1)).toBe("reset whole");
        expect(h.status()).toBe("live");
    });

    test("a screen that doesn't close the gap is loaded once more", async () => {
        const h = await openLive();
        h.output("three", 3);
        h.last(MSG.SESSION_SNAPSHOT).resolve(snapshot("too old", 1));
        await flush();
        expect(h.ofType(MSG.SESSION_SNAPSHOT)).toHaveLength(3);
        h.last(MSG.SESSION_SNAPSHOT).resolve(snapshot("whole", 3));
        await flush();
        expect(h.calls.at(-1)).toBe("reset whole");
        expect(h.calls).not.toContain("reset too old");
        expect(h.status()).toBe("live");
    });

    test("a resync reloads the screen, only for this terminal", async () => {
        const h = await openLive();
        h.emit(MSG.TERMINAL_RESYNC, { sessionIds: ["s2"] });
        expect(h.ofType(MSG.SESSION_SNAPSHOT)).toHaveLength(1);
        h.emit(MSG.TERMINAL_RESYNC, { sessionIds: ["s2", "s1"] });
        expect(h.ofType(MSG.SESSION_SNAPSHOT)).toHaveLength(2);
        h.controller.input("still works");
        await h.answer("whole", 7);
        expect(h.calls.at(-1)).toBe("reset whole");
        expect(h.inputs()).toEqual(["still works"]);
    });
});

describe("terminal controller: input", () => {
    test("keeps its order", async () => {
        const h = await openLive();
        for (const key of "abc") h.controller.input(key);
        h.controller.paste("text");
        h.controller.input("d");
        h.controller.input("e");
        await flush();
        expect(h.inputs()).toEqual(["a", "b", "c", "text", "d", "e"]);
        expect(h.last(MSG.SESSION_INPUT).payload).toEqual({ sessionId: "s1", data: "e" });
    });

    test("a key typed during a paste comes after it", async () => {
        const h = await openLive();
        let giveText: (text: string) => void = () => {};
        let giveMode: (bracketed: boolean) => void = () => {};
        h.setBracketed(new Promise((resolve) => (giveMode = resolve)));
        h.controller.paste(new Promise((resolve) => (giveText = resolve)));
        h.controller.input("x");
        await flush();
        giveText("a\nb");
        await flush();
        expect(h.inputs()).toEqual([]);
        giveMode(true);
        await flush();
        expect(h.inputs()).toEqual(["\x1b[200~a\rb\x1b[201~", "x"]);
    });

    test("a clipboard that can't be read, or is empty, holds nothing up", async () => {
        const h = await openLive();
        h.controller.paste(Promise.reject(new Error("denied")));
        h.controller.paste("");
        h.controller.input("x");
        await flush();
        expect(h.inputs()).toEqual(["x"]);
    });

    test("a paste never reaches another terminal", async () => {
        const interruptions: ((h: Awaited<ReturnType<typeof openLive>>) => Promise<void>)[] = [
            async (h) => {
                h.controller.setShown(false);
                h.controller.setShown(true);
                await h.answer();
            },
            async (h) => {
                h.controller.setConnection(0);
                h.controller.setConnection(2);
                await h.answer();
            },
            async (h) => {
                h.emit(MSG.SESSION_EXITED, { sessionId: "s1", exitCode: 0 });
            },
        ];
        for (const interrupt of interruptions) {
            const h = await openLive();
            let giveText: (text: string) => void = () => {};
            h.controller.paste(new Promise((resolve) => (giveText = resolve)));
            h.controller.input("x");
            await interrupt(h);
            giveText("secret");
            await flush();
            expect(h.inputs()).toEqual([]);
        }
    });
});

describe("terminal controller: the end", () => {
    test("writes the exit line, stops input and never touches the screen again", async () => {
        const h = await openLive();
        h.emit(MSG.SESSION_EXITED, { sessionId: "s2", exitCode: 1 });
        expect(h.status()).toBe("live");
        h.emit(MSG.SESSION_EXITED, { sessionId: "s1", exitCode: 3 });
        expect(h.status()).toBe("ended");
        expect(h.calls.at(-1)).toBe(`write ${terminalExitLine(3)}`);
        // A restored chat has the same id: this one must not hold its size.
        h.last(MSG.TERMINAL_DETACH).reject(new Error("too late"));

        const written = h.calls.length;
        const sent = h.requests.length;
        h.controller.input("x");
        h.output("restored elsewhere", 1);
        h.emit(MSG.TERMINAL_RESYNC, { sessionIds: ["s1"] });
        h.controller.setConnection(0);
        h.controller.setConnection(2);
        h.controller.setShown(false);
        h.controller.setShown(true);
        h.controller.setSize({ cols: 10, rows: 10 });
        h.controller.retry();
        await flush();
        expect(h.calls).toHaveLength(written);
        expect(h.requests).toHaveLength(sent);
        expect(h.status()).toBe("ended");
    });

    test("ends while the screen is still loading", async () => {
        const h = setup();
        h.open();
        const loading = h.last(MSG.SESSION_SNAPSHOT);
        h.emit(MSG.SESSION_EXITED, { sessionId: "s1", exitCode: 0 });
        loading.resolve(snapshot("late"));
        h.last(MSG.TERMINAL_ATTACH).reject(new Error("This terminal isn't running"));
        await flush();
        expect(h.calls).toEqual([`write ${terminalExitLine(0)}`]);
        expect(h.status()).toBe("ended");
    });
});
