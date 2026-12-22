import { afterEach, describe, expect, test } from "bun:test";
import { MSG } from "@taskflow/shared";
import type { UsageLimitAccount, UsageLimitsResponse } from "@taskflow/shared";
import { closeConnection, openConnection } from "@/lib/connection-registry";
import { startTestServer, type TestServer } from "@/lib/test-ws-server";
import { resetBackend } from "./store-reset";
import { useUsageLimitsStore } from "./usage-limits-store";

function account(label: string): UsageLimitAccount {
    return {
        id: `claude:${label}`,
        agent: "claude",
        label,
        plan: null,
        weekly: null,
        readAt: null,
        error: null,
    };
}

/** A backend whose answers wait until the test gives them, in request order. */
interface HeldBackend {
    server: TestServer;
    requests(): number;
    answer(labels: string[]): void;
}

const servers: TestServer[] = [];

async function attach(backendId: string): Promise<HeldBackend> {
    const waiting: ((response: UsageLimitsResponse) => void)[] = [];
    const server = startTestServer(backendId, (type) =>
        type === MSG.USAGE_LIMITS_GET
            ? new Promise<UsageLimitsResponse>((resolve) => waiting.push(resolve))
            : {},
    );
    servers.push(server);
    await openConnection(backendId, server.origin);
    return {
        server,
        requests: () => server.received.filter((r) => r.type === MSG.USAGE_LIMITS_GET).length,
        answer(labels) {
            const resolve = waiting.shift();
            if (!resolve) throw new Error("no request is waiting");
            resolve({ accounts: labels.map(account) });
        },
    };
}

async function until(predicate: () => boolean): Promise<void> {
    const deadline = Date.now() + 2000;
    while (!predicate()) {
        if (Date.now() > deadline) throw new Error("timed out");
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
}

const state = () => useUsageLimitsStore.getState();
const labels = () => state().accounts?.map((a) => a.label) ?? null;

/** Fetches and answers, so `backendId`'s rows are showing. */
async function load(backend: HeldBackend, backendId: string, rows: string[]): Promise<void> {
    const sent = backend.requests();
    const fetching = state().fetchUsageLimits(backendId);
    await until(() => backend.requests() > sent);
    backend.answer(rows);
    await fetching;
}

afterEach(() => {
    for (const id of ["a", "b"]) {
        closeConnection(id, "detach");
        resetBackend(id);
    }
    servers.splice(0).forEach((server) => server.stop());
});

describe("usage limits store", () => {
    test("a fetch fills the rows", async () => {
        const a = await attach("a");
        const fetching = state().fetchUsageLimits("a");
        expect(state()).toMatchObject({ backendId: "a", accounts: null, loading: true });

        await until(() => a.requests() === 1);
        a.answer(["Work"]);
        await fetching;

        expect(labels()).toEqual(["Work"]);
        expect(state()).toMatchObject({ backendId: "a", loading: false, error: null });
    });

    test("a second fetch keeps the old rows while it runs", async () => {
        const a = await attach("a");
        await load(a, "a", ["Old"]);

        const fetching = state().fetchUsageLimits("a");
        expect(labels()).toEqual(["Old"]);
        expect(state().loading).toBe(true);

        await until(() => a.requests() === 2);
        a.answer(["New"]);
        await fetching;
        expect(labels()).toEqual(["New"]);
    });

    test("a failed fetch keeps the rows and sets the error, and the next good one clears it", async () => {
        const a = await attach("a");
        await load(a, "a", ["Work"]);
        closeConnection("a", "detach");

        await state().fetchUsageLimits("a");
        expect(labels()).toEqual(["Work"]);
        expect(state().loading).toBe(false);
        expect(state().error).toBeString();

        await openConnection("a", a.server.origin);
        await load(a, "a", ["Work"]);
        expect(state().error).toBeNull();
    });

    test("another backend's fetch clears the rows and the error first", async () => {
        const a = await attach("a");
        await attach("b");
        await load(a, "a", ["Work"]);
        closeConnection("a", "detach");
        await state().fetchUsageLimits("a");

        void state().fetchUsageLimits("b");

        expect(state()).toMatchObject({
            backendId: "b",
            accounts: null,
            loading: true,
            error: null,
        });
    });

    test("an answer that lands after a fetch for another backend changes nothing", async () => {
        const a = await attach("a");
        const b = await attach("b");
        const first = state().fetchUsageLimits("a");
        await until(() => a.requests() === 1);
        const second = state().fetchUsageLimits("b");
        await until(() => b.requests() === 1);

        a.answer(["From A"]);
        await first;
        expect(state()).toMatchObject({ backendId: "b", accounts: null, loading: true });

        b.answer(["From B"]);
        await second;
        expect(labels()).toEqual(["From B"]);
    });

    test("going back to a backend whose first fetch still runs asks it again", async () => {
        const a = await attach("a");
        await attach("b");
        const stale = state().fetchUsageLimits("a");
        await until(() => a.requests() === 1);
        void state().fetchUsageLimits("b");
        const fresh = state().fetchUsageLimits("a");
        await until(() => a.requests() === 2);

        a.answer(["Stale"]);
        await stale;
        expect(state()).toMatchObject({ backendId: "a", accounts: null, loading: true });

        a.answer(["Fresh"]);
        await fresh;
        expect(labels()).toEqual(["Fresh"]);
    });

    test("an answer or a failure that lands after a reset changes nothing", async () => {
        const a = await attach("a");
        const empty = { backendId: null, accounts: null, loading: false, error: null };
        const answered = state().fetchUsageLimits("a");
        await until(() => a.requests() === 1);
        resetBackend("a");
        expect(state()).toMatchObject(empty);
        a.answer(["Late"]);
        await answered;
        expect(state()).toMatchObject(empty);

        const failed = state().fetchUsageLimits("a");
        await until(() => a.requests() === 2);
        resetBackend("a");
        closeConnection("a", "detach");
        await failed;
        expect(state()).toMatchObject(empty);
    });

    test("resetting another backend leaves the rows alone", async () => {
        const a = await attach("a");
        await load(a, "a", ["Work"]);

        resetBackend("b");

        expect(labels()).toEqual(["Work"]);
    });

    test("a second fetch for the same backend while one runs sends nothing", async () => {
        const a = await attach("a");
        const first = state().fetchUsageLimits("a");
        const second = state().fetchUsageLimits("a");
        await until(() => a.requests() === 1);
        a.answer(["Work"]);
        await Promise.all([first, second]);

        expect(a.requests()).toBe(1);
        expect(labels()).toEqual(["Work"]);
    });
});
