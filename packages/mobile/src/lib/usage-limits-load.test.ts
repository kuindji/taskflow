import { describe, expect, test } from "bun:test";
import {
    usageAccountsKey,
    type UsageLimitAccount,
    type UsageLimitsResponse,
} from "@taskflow/shared";

import {
    createUsageLimitsLoader,
    isSocketUp,
    shouldLoad,
    type LoadGate,
    type UsageLimitsLoad,
} from "./usage-limits-load";

function account(id: string): UsageLimitAccount {
    return {
        id,
        agent: "codex",
        label: "Codex",
        plan: null,
        weekly: null,
        readAt: null,
        error: null,
    };
}

/** Requests that the test answers itself, oldest first. */
function controlled() {
    const waiting: Array<{
        resolve: (response: UsageLimitsResponse) => void;
        reject: (error: Error) => void;
    }> = [];
    let calls = 0;
    return {
        request: () => {
            calls += 1;
            return new Promise<UsageLimitsResponse>((resolve, reject) =>
                waiting.push({ resolve, reject }),
            );
        },
        calls: () => calls,
        answer: (...ids: string[]) => waiting.shift()?.resolve({ accounts: ids.map(account) }),
        fail: (message: string) => waiting.shift()?.reject(new Error(message)),
    };
}

describe("isSocketUp", () => {
    test("connecting counts as up: requests work before the projects have loaded", () => {
        expect(isSocketUp("connecting", null)).toBe(true);
    });

    test("connected follows the socket, and null means it hasn't been read yet", () => {
        expect(isSocketUp("connected", null)).toBe(true);
        expect(isSocketUp("connected", "connected")).toBe(true);
        expect(isSocketUp("connected", "reconnecting")).toBe(false);
        expect(isSocketUp("connected", "connecting")).toBe(false);
        expect(isSocketUp("connected", "unauthorized")).toBe(false);
    });

    test("every other state is down", () => {
        for (const kind of [
            "starting",
            "no-machines",
            "unreachable",
            "revoked",
            "incompatible",
        ] as const) {
            expect(isSocketUp(kind, null)).toBe(false);
            expect(isSocketUp(kind, "connected")).toBe(false);
        }
    });
});

describe("createUsageLimitsLoader", () => {
    test("loads once for two calls and tells its listeners", async () => {
        const c = controlled();
        const loader = createUsageLimitsLoader(c.request);
        const seen: string[] = [];
        const off = loader.subscribe(() => seen.push(loader.getSnapshot().status));
        expect(loader.getSnapshot()).toEqual({ accounts: null, status: "idle" });

        const first = loader.load();
        const second = loader.load();
        expect(c.calls()).toBe(1);
        c.answer("codex:default");
        await Promise.all([first, second]);
        expect(loader.getSnapshot()).toEqual({
            accounts: [account("codex:default")],
            status: "idle",
        });
        expect(seen).toEqual(["loading", "idle"]);

        off();
        void loader.load();
        expect(c.calls()).toBe(2);
        expect(seen).toHaveLength(2);
    });

    test("a failure keeps the rows", async () => {
        const c = controlled();
        const loader = createUsageLimitsLoader(c.request);
        const first = loader.load();
        c.answer("codex:default");
        await first;

        const second = loader.load();
        c.fail("Connection lost");
        await second;
        expect(loader.getSnapshot()).toEqual({
            accounts: [account("codex:default")],
            status: "failed",
        });
    });

    test("an old backend's answers mean unsupported", async () => {
        for (const message of [
            'Message type "usage-limits:get" is not permitted for mobile',
            "No handler for message type: usage-limits:get",
        ]) {
            const c = controlled();
            const loader = createUsageLimitsLoader(c.request);
            const load = loader.load();
            c.fail(message);
            await load;
            expect(loader.getSnapshot()).toEqual({ accounts: null, status: "unsupported" });
        }
    });

    test("dispose drops the rows and an answer still on its way", async () => {
        const c = controlled();
        const loader = createUsageLimitsLoader(c.request);
        const first = loader.load();
        c.answer("codex:default");
        await first;

        const late = loader.load();
        loader.dispose();
        expect(loader.getSnapshot()).toEqual({ accounts: null, status: "idle" });
        let changes = 0;
        loader.subscribe(() => (changes += 1));
        c.answer("claude:default");
        await late;
        expect(loader.getSnapshot()).toEqual({ accounts: null, status: "idle" });
        expect(changes).toBe(0);
    });
});

test("an account moved to another folder: its row and the answer on its way go, the rest stay", async () => {
    const key = (homeDir: string) =>
        usageAccountsKey({ codex: { accounts: [{ id: "work", name: "Work", homeDir }] } });
    const c = controlled();
    const loader = createUsageLimitsLoader(c.request);
    const first = loader.load();
    c.answer("codex:default", "codex:work");
    await first;

    const late = loader.load();
    loader.dropMoved(key("/old"), key("/new"));
    const kept: UsageLimitsLoad = { accounts: [account("codex:default")], status: "idle" };
    expect(loader.getSnapshot()).toEqual(kept);
    c.answer("codex:default", "codex:work");
    await late;
    expect(loader.getSnapshot()).toEqual(kept);
});

describe("shouldLoad", () => {
    /** Feeds gates in order, as the hook does, and lists which of them load. */
    function loads(...gates: LoadGate[]): boolean[] {
        return gates.map((gate, i) => shouldLoad(gates[i - 1] ?? null, gate));
    }
    const ready: LoadGate = {
        active: true,
        readyEpoch: 1,
        socketUp: true,
        foreground: true,
        accountsKey: "[]",
    };

    test("first connection, handshake done, projects still loading: loads", () => {
        const socketUp = isSocketUp("connecting", null);
        expect(loads({ ...ready, socketUp })).toEqual([true]);
    });

    test("selected before the handshake: loads once, when ready", () => {
        expect(loads({ ...ready, readyEpoch: 0 }, ready, { ...ready })).toEqual([
            false,
            true,
            false,
        ]);
    });

    test("the same backend reconnecting while active: loads again", () => {
        expect(loads(ready, { ...ready, readyEpoch: 0 }, { ...ready, readyEpoch: 2 })).toEqual([
            true,
            false,
            true,
        ]);
        expect(loads(ready, { ...ready, readyEpoch: 2 })).toEqual([true, true]);
    });

    test("while the socket is down nothing loads, and its return loads once", () => {
        const down = { ...ready, socketUp: false };
        const quiet = [
            { ...down, active: false },
            down,
            { ...down, foreground: false },
            down,
        ] satisfies LoadGate[];
        const none = quiet.map(() => false);
        expect(loads(...quiet, ready, ready)).toEqual([...none, true, false]);
        expect(loads(...quiet, { ...ready, readyEpoch: 2 })).toEqual([...none, true]);
    });

    test("coming to the foreground while ready: loads", () => {
        expect(loads(ready, { ...ready, foreground: false }, ready)).toEqual([true, false, true]);
    });

    test("an account moved to another folder: loads, once the tab shows", () => {
        const moved = { ...ready, accountsKey: '[["claude:1","/new","Work"]]' };
        expect(loads(ready, moved, { ...moved })).toEqual([true, true, false]);
        expect(loads(ready, { ...moved, active: false }, moved)).toEqual([true, false, true]);
    });

    test("coming back to the tab: loads", () => {
        expect(loads(ready, { ...ready, active: false }, ready)).toEqual([true, false, true]);
    });

    test("another tab or another route on top: never", () => {
        const away = { ...ready, active: false };
        expect(
            loads({ ...away, readyEpoch: 0 }, away, { ...away, foreground: false }, away, {
                ...away,
                readyEpoch: 2,
            }),
        ).toEqual([false, false, false, false, false]);
    });
});

test("a failed load while connecting, then a new epoch: loads again", async () => {
    const c = controlled();
    const loader = createUsageLimitsLoader(c.request);
    const gate: LoadGate = {
        active: true,
        readyEpoch: 1,
        socketUp: isSocketUp("connecting", null),
        foreground: true,
        accountsKey: "[]",
    };
    expect(shouldLoad(null, gate)).toBe(true);
    const first = loader.load();
    c.fail("Connection lost");
    await first;
    expect(loader.getSnapshot().status).toBe("failed");

    expect(shouldLoad(gate, { ...gate, readyEpoch: 2 })).toBe(true);
    const second = loader.load();
    c.answer("codex:default");
    await second;
    expect(loader.getSnapshot()).toEqual({ accounts: [account("codex:default")], status: "idle" });
});
