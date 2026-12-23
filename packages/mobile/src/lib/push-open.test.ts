import { describe, expect, test } from "bun:test";

import type { ConnectionState } from "./connection-controller";
import type { SavedMachine } from "./machines";
import { createPushOpen, OPEN_WITHIN_MS } from "./push-open";

function machine(id: string, token: string | null = `pair-${id}.secret`): SavedMachine {
    return { id, label: id, origin: `https://${id}.ts.net`, token, pairedAt: "" };
}

const connecting = (id: string): ConnectionState => ({ kind: "connecting", machine: machine(id) });
const connected = (id: string): ConnectionState => ({
    kind: "connected",
    machine: machine(id),
    updateSuggested: false,
    // The tap never uses the client.
    client: {} as Extract<ConnectionState, { kind: "connected" }>["client"],
});

const ALERT = { device: "pair-a", sessionId: "s1", requestId: "r1" };
const NOT_PAIRED = "That machine is no longer paired with this device.";
const GONE = "That session is no longer in the sidebar.";

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** An app connected to machine A with its data loaded, unless told otherwise. */
function setup() {
    const world = {
        machines: [machine("a"), machine("b")],
        state: connected("a"),
        loaded: true,
        loads: 1,
        navigationReady: true,
        busy: false,
        chats: new Set(["s1", "s2"]),
    };
    const opened: { sessionId: string; requestId: string | null }[] = [];
    const said: string[] = [];
    const switched: string[] = [];
    const timers: { run: () => void; delayMs: number; cancelled: boolean }[] = [];
    let reloads = 0;
    const open = createPushOpen({
        machines: () => world.machines,
        connection: () => world.state,
        lists: () => ({ loaded: world.loaded, loads: world.loads }),
        isNavigationReady: () => world.navigationReady,
        isSheetBusy: () => world.busy,
        switchTo: (id) => {
            switched.push(id);
            return Promise.resolve().then(() => {
                world.state = connecting(id);
                world.loaded = false;
                world.loads = 0;
                world.navigationReady = false;
            });
        },
        reload: () => {
            reloads += 1;
        },
        openAlert: (alert) => {
            if (world.busy) return "busy";
            if (!world.chats.has(alert.sessionId)) return "missing";
            opened.push(alert);
            return "opened";
        },
        say: (message) => said.push(message),
        schedule: (run, delayMs) => {
            const timer = { run, delayMs, cancelled: false };
            timers.push(timer);
            return () => {
                timer.cancelled = true;
            };
        },
    });
    return {
        world,
        opened,
        said,
        switched,
        timers,
        open,
        reloads: () => reloads,
        /** Changes what the app sees, then lets the tap look again. */
        change(patch: Partial<typeof world>) {
            Object.assign(world, patch);
            open.advance();
        },
        isWaiting: () => timers.some((timer) => !timer.cancelled),
    };
}

describe("a tap on a notification", () => {
    test("opens the chat with its request", () => {
        const t = setup();
        t.open.tapped(ALERT);
        expect(t.opened).toEqual([{ sessionId: "s1", requestId: "r1" }]);
        expect(t.switched).toEqual([]);
        expect(t.isWaiting()).toBe(false);
        t.open.advance();
        expect(t.opened).toHaveLength(1);
    });

    test("that launched the app waits for the machines, the data and the screens", () => {
        const t = setup();
        Object.assign(t.world, {
            machines: [],
            state: { kind: "starting" },
            loaded: false,
            loads: 0,
            navigationReady: false,
        });
        t.open.tapped(ALERT);
        t.change({ machines: [machine("a")] });
        expect(t.said).toEqual([]);
        t.change({ state: connecting("a") });
        t.change({ navigationReady: true });
        t.change({ loads: 1, loaded: true });
        expect(t.opened).toEqual([]);
        t.change({ state: connected("a") });
        expect(t.opened).toHaveLength(1);
        expect(t.switched).toEqual([]);
    });

    test("for another machine switches first", async () => {
        const t = setup();
        t.open.tapped({ ...ALERT, device: "pair-b" });
        t.open.advance();
        expect(t.switched).toEqual(["b"]);
        await settle();
        t.open.advance();
        expect(t.opened).toEqual([]);
        t.change({ state: connected("b"), loaded: true, loads: 1 });
        expect(t.opened).toEqual([]);
        t.change({ navigationReady: true });
        expect(t.opened).toEqual([{ sessionId: "s1", requestId: "r1" }]);
    });

    test("for another machine, with the screens ready before the data", async () => {
        const t = setup();
        t.open.tapped({ ...ALERT, device: "pair-b" });
        await settle();
        t.change({ navigationReady: true });
        t.change({ state: connected("b") });
        expect(t.opened).toEqual([]);
        t.change({ loaded: true, loads: 1 });
        expect(t.opened).toHaveLength(1);
    });

    test("for a machine that was removed says so", () => {
        const t = setup();
        t.open.tapped({ ...ALERT, device: "pair-gone" });
        expect(t.said).toEqual([NOT_PAIRED]);
        expect(t.isWaiting()).toBe(false);
    });

    test("for a machine that signed this device out says so", () => {
        const t = setup();
        t.world.machines = [machine("a"), machine("b", null)];
        t.open.tapped({ ...ALERT, device: "pair-b" });
        expect(t.said).toEqual([NOT_PAIRED]);
        expect(t.switched).toEqual([]);
    });

    test("for a machine that refuses the token while the tap waits says so", () => {
        const t = setup();
        t.world.state = connecting("a");
        t.open.tapped(ALERT);
        t.change({ machines: [machine("a", null)] });
        expect(t.said).toEqual([NOT_PAIRED]);
    });

    test("gives up on a machine that never connects", async () => {
        const t = setup();
        t.open.tapped({ ...ALERT, device: "pair-b" });
        await settle();
        t.open.advance();
        const [timer] = t.timers;
        expect(timer?.delayMs).toBe(OPEN_WITHIN_MS);
        timer?.run();
        t.change({ state: connected("b"), loaded: true, loads: 1, navigationReady: true });
        expect(t.opened).toEqual([]);
        expect(t.said).toEqual([]);
    });

    test("gives up when the owner switches away", async () => {
        const t = setup();
        t.open.tapped({ ...ALERT, device: "pair-b" });
        await settle();
        t.open.advance();
        t.change({ state: connecting("a") });
        expect(t.isWaiting()).toBe(false);
        t.change({ state: connected("b"), loaded: true, navigationReady: true });
        expect(t.opened).toEqual([]);
        expect(t.switched).toEqual(["b"]);
    });

    test("gives up when the owner's own switch wins", async () => {
        const t = setup();
        t.open.tapped({ ...ALERT, device: "pair-b" });
        // The controller drops the older of two switches.
        await Promise.resolve();
        t.world.state = connecting("a");
        await settle();
        expect(t.isWaiting()).toBe(false);
    });

    test("a newer tap replaces it", () => {
        const t = setup();
        t.world.navigationReady = false;
        t.open.tapped(ALERT);
        t.open.tapped({ device: "pair-a", sessionId: "s2", outcome: "o1" });
        t.change({ navigationReady: true });
        expect(t.opened).toEqual([{ sessionId: "s2", requestId: null }]);
        expect(t.isWaiting()).toBe(false);
    });

    test("a test notification only opens the app", () => {
        const t = setup();
        t.open.tapped({ device: "pair-b" });
        t.open.tapped({ device: "pair-gone" });
        expect([t.opened, t.said, t.switched]).toEqual([[], [], []]);
        expect(t.isWaiting()).toBe(false);
    });

    test("a busy sheet keeps the screen, on this machine and before a switch", () => {
        const t = setup();
        t.world.busy = true;
        t.open.tapped(ALERT);
        t.open.tapped({ ...ALERT, device: "pair-b" });
        t.change({ busy: false });
        expect([t.opened, t.said, t.switched]).toEqual([[], [], []]);
    });

    test("nothing happens after dispose", () => {
        const t = setup();
        t.world.navigationReady = false;
        t.open.tapped(ALERT);
        t.open.dispose();
        t.change({ navigationReady: true });
        expect(t.opened).toEqual([]);
        expect(t.isWaiting()).toBe(false);
    });
});

describe("a chat that isn't in the lists", () => {
    test("is found after a reload", () => {
        const t = setup();
        t.world.chats = new Set();
        t.open.tapped(ALERT);
        t.open.advance();
        expect(t.reloads()).toBe(1);
        expect(t.said).toEqual([]);
        // The tasks land before the load is counted.
        t.change({ chats: new Set(["s1"]) });
        expect(t.opened).toHaveLength(1);
    });

    test("is gone once a reload didn't bring it", () => {
        const t = setup();
        t.world.chats = new Set();
        t.open.tapped(ALERT);
        t.change({ loads: 2 });
        expect(t.said).toEqual([GONE]);
        expect(t.reloads()).toBe(1);
        expect(t.isWaiting()).toBe(false);
    });

    test("is waited for when the reload fails, until a reconnect brings it", () => {
        const t = setup();
        t.world.chats = new Set();
        t.open.tapped(ALERT);
        t.open.advance();
        t.change({ chats: new Set(["s1"]), loads: 2 });
        expect(t.said).toEqual([]);
        expect(t.opened).toHaveLength(1);
        expect(t.reloads()).toBe(1);
    });

    test("is waited for while a failed first load is tried again", () => {
        const t = setup();
        Object.assign(t.world, { chats: new Set(), loaded: false, loads: 0 });
        t.open.tapped(ALERT);
        expect(t.reloads()).toBe(0);
        t.change({ chats: new Set(["s1"]), loaded: true, loads: 1 });
        expect(t.opened).toHaveLength(1);
        expect(t.said).toEqual([]);
    });
});
