import { afterEach, describe, expect, test } from "bun:test";
import { MSG } from "@taskflow/shared";
import type { ProviderStatus } from "@taskflow/shared";
import type { Scoped } from "@/lib/backend-scope";
import { closeConnection, openConnection } from "@/lib/connection-registry";
import { startTestServer, type TestServer } from "@/lib/test-ws-server";
import { useProviderUpdateStore } from "./provider-update-store";
import { resetBackend } from "./store-reset";

const { fetchProviderUpdates, updateProvider } = useProviderUpdateStore.getState();

function status(
    type: ProviderStatus["type"],
    changes: Partial<ProviderStatus> = {},
): ProviderStatus {
    return {
        type,
        installed: "1.0.0",
        latest: "2.0.0",
        availability: "available",
        liveSessions: 0,
        ...changes,
    };
}

async function until(predicate: () => boolean): Promise<void> {
    const deadline = Date.now() + 2000;
    while (!predicate()) {
        if (Date.now() > deadline) throw new Error("timed out waiting for the store");
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
}

const servers: TestServer[] = [];

interface Answers {
    list: () => unknown;
    update?: (payload: unknown) => unknown;
}

async function connect(backendId: string, { list, update }: Answers): Promise<TestServer> {
    const server = startTestServer(backendId, (type, payload) => {
        if (type === MSG.PROVIDER_UPDATES_LIST) return list();
        if (type === MSG.PROVIDER_UPDATE) return update?.(payload);
        return {};
    });
    servers.push(server);
    await openConnection(backendId, server.origin);
    return server;
}

function rows(): string[] {
    return useProviderUpdateStore
        .getState()
        .providers.map(({ backendId, type }) => `${backendId}:${type}`);
}

function firstRow(): Scoped<ProviderStatus> {
    const row = useProviderUpdateStore.getState().providers.at(0);
    if (!row) throw new Error("no row");
    return row;
}

function requests(server: TestServer, type: string): unknown[] {
    return server.received.filter((r) => r.type === type).map((r) => r.payload);
}

afterEach(() => {
    for (const id of ["a", "b"]) {
        closeConnection(id, "detach");
        resetBackend(id);
    }
    servers.splice(0).forEach((server) => server.stop());
});

describe("provider update store", () => {
    test("a broadcast replaces one backend's rows only", async () => {
        const serverA = await connect("a", { list: () => ({ providers: [status("codex")] }) });
        await connect("b", { list: () => ({ providers: [status("pi")] }) });
        await fetchProviderUpdates("a");
        await fetchProviderUpdates("b");
        expect(rows()).toEqual(["a:codex", "b:pi"]);

        serverA.broadcast(MSG.PROVIDER_UPDATES_LIST, {
            providers: [status("claude"), status("kimi")],
        });
        await until(() => rows().includes("a:kimi"));

        expect(rows()).toEqual(["a:claude", "a:kimi", "b:pi"]);
    });

    test("asks for a check only when told to", async () => {
        const server = await connect("a", { list: () => ({ providers: [] }) });
        await fetchProviderUpdates("a");
        await fetchProviderUpdates("a", true);

        expect(requests(server, MSG.PROVIDER_UPDATES_LIST)).toEqual([
            { recheck: false },
            { recheck: true },
        ]);
    });

    test("a reset drops the rows, and a late answer brings nothing back", async () => {
        const held: ((response: unknown) => void)[] = [];
        let hold = false;
        const response = { providers: [status("codex")] };
        await connect("a", {
            list: () => (hold ? new Promise((resolve) => held.push(resolve)) : response),
        });
        await fetchProviderUpdates("a");
        expect(rows()).toEqual(["a:codex"]);

        hold = true;
        const late = fetchProviderUpdates("a");
        await until(() => held.length === 1);
        resetBackend("a");
        expect(rows()).toEqual([]);
        held[0]?.(response);
        await late;

        expect(rows()).toEqual([]);
    });

    test("a backend that does not know the message has no rows", async () => {
        let answer: unknown = { providers: [status("codex")] };
        await connect("a", { list: () => answer });
        await fetchProviderUpdates("a");
        expect(rows()).toEqual(["a:codex"]);

        // The machine came back with an older backend.
        answer = new Error(`No handler for message type: ${MSG.PROVIDER_UPDATES_LIST}`);
        await fetchProviderUpdates("a");

        expect(rows()).toEqual([]);
    });

    test("an accepted update sends the agent and the confirmed count", async () => {
        const server = await connect("a", {
            list: () => ({ providers: [status("codex", { liveSessions: 2 })] }),
            update: () => ({ ok: true }),
        });
        await fetchProviderUpdates("a");

        expect(await updateProvider(firstRow(), 2)).toBeNull();

        expect(requests(server, MSG.PROVIDER_UPDATE)).toEqual([
            { type: "codex", confirmedSessions: 2 },
        ]);
        expect(firstRow().run).toBeUndefined();
    });

    test("changed sessions ask for a new confirmation", async () => {
        await connect("a", {
            list: () => ({ providers: [status("codex")] }),
            update: () => ({ ok: false, reason: "sessions-changed", liveSessions: 3 }),
        });
        await fetchProviderUpdates("a");

        expect(await updateProvider(firstRow(), 0)).toEqual({ confirm: 3 });
        expect(firstRow().run).toBeUndefined();
    });

    test("an update that is no longer available fetches the rows again", async () => {
        let list = [status("codex", { run: { state: "failed", message: "old" } })];
        const server = await connect("a", {
            list: () => ({ providers: list }),
            update: () => ({ ok: false, reason: "not-available" }),
        });
        await fetchProviderUpdates("a");
        const row = firstRow();
        list = [status("codex", { availability: "current" })];

        expect(await updateProvider(row, 0)).toBeNull();

        expect(requests(server, MSG.PROVIDER_UPDATES_LIST)).toHaveLength(2);
        expect(firstRow()).toEqual({ ...list[0], backendId: "a" });
    });

    test("a rejected update marks only its row as failed", async () => {
        await connect("a", {
            list: () => ({ providers: [status("codex"), status("pi")] }),
            update: () => new Error("disk full"),
        });
        await fetchProviderUpdates("a");

        expect(await updateProvider(firstRow(), 0)).toBeNull();

        expect(useProviderUpdateStore.getState().providers.map((row) => row.run)).toEqual([
            { state: "failed", message: "disk full" },
            undefined,
        ]);
    });

    test("an update that settles after its backend was reset changes nothing", async () => {
        const settle: ((answer: unknown) => void)[] = [];
        const server = await connect("a", {
            list: () => ({ providers: [status("codex")] }),
            update: () => new Promise((resolve) => settle.push(resolve)),
        });
        await fetchProviderUpdates("a");
        const update = updateProvider(firstRow(), 0);
        await until(() => settle.length === 1);
        resetBackend("a");
        await fetchProviderUpdates("a");
        settle[0]?.({ ok: false, reason: "sessions-changed", liveSessions: 3 });
        expect(await update).toBeNull();

        const failing = updateProvider(firstRow(), 0);
        await until(() => settle.length === 2);
        resetBackend("a");
        await fetchProviderUpdates("a");
        settle[1]?.(new Error("late"));
        expect(await failing).toBeNull();

        expect(firstRow().run).toBeUndefined();
        expect(requests(server, MSG.PROVIDER_UPDATES_LIST)).toHaveLength(3);
    });
});
