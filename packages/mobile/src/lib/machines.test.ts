import { describe, expect, test } from "bun:test";
import {
    machineOfPush,
    markRevoked,
    parseSavedMachines,
    removeMachine,
    renameMachine,
    upsertMachine,
    type MachineList,
} from "./machines";

const empty: MachineList = { machines: [], lastUsedId: null };
const origin = "https://studio.tail1234.ts.net";

describe("saved machines", () => {
    test("upserting the same origin twice keeps one entry with the new token and the same id", () => {
        const once = upsertMachine(empty, { label: "studio", origin, token: "t1", pairedAt: "a" });
        const twice = upsertMachine(once, { label: "Studio", origin, token: "t2", pairedAt: "b" });
        expect(twice.machines).toHaveLength(1);
        expect(twice.machines[0]?.id).toBe(once.machines[0]?.id ?? "");
        expect(twice.machines[0]?.token).toBe("t2");
        expect(twice.machines[0]?.label).toBe("Studio");
    });

    test("an explicit id is kept for a new machine", () => {
        const list = upsertMachine(empty, {
            id: "x",
            label: "a",
            origin,
            token: "t",
            pairedAt: "a",
        });
        expect(list.machines[0]?.id).toBe("x");
    });

    test("removing the last-used machine clears lastUsedId", () => {
        const list: MachineList = {
            ...upsertMachine(empty, { id: "a", label: "a", origin, token: "t", pairedAt: "a" }),
            lastUsedId: "a",
        };
        expect(removeMachine(list, "a")).toEqual({ machines: [], lastUsedId: null });
    });

    test("removing another machine keeps lastUsedId", () => {
        let list = upsertMachine(empty, { id: "a", label: "a", origin, token: "t", pairedAt: "a" });
        list = upsertMachine(list, {
            id: "b",
            label: "b",
            origin: "https://b.tail1234.ts.net",
            token: "t",
            pairedAt: "a",
        });
        list = { ...list, lastUsedId: "a" };
        const next = removeMachine(list, "b");
        expect(next.lastUsedId).toBe("a");
        expect(next.machines.map((m) => m.id)).toEqual(["a"]);
    });

    test("markRevoked drops the token, keeps the entry and lastUsedId; re-pairing restores it on the same id", () => {
        const list: MachineList = {
            ...upsertMachine(empty, { id: "a", label: "a", origin, token: "t", pairedAt: "a" }),
            lastUsedId: "a",
        };
        const revoked = markRevoked(list, "a");
        expect(revoked.machines[0]?.token).toBeNull();
        expect(revoked.lastUsedId).toBe("a");
        const repaired = upsertMachine(revoked, { label: "a", origin, token: "t2", pairedAt: "b" });
        expect(repaired.machines).toHaveLength(1);
        expect(repaired.machines[0]?.id).toBe("a");
        expect(repaired.machines[0]?.token).toBe("t2");
    });

    test("renameMachine changes only the label", () => {
        const list = upsertMachine(empty, {
            id: "a",
            label: "a",
            origin,
            token: "t",
            pairedAt: "p",
        });
        expect(renameMachine(list, "a", "Studio").machines[0]).toEqual({
            id: "a",
            label: "Studio",
            origin,
            token: "t",
            pairedAt: "p",
        });
    });
});

describe("parseSavedMachines", () => {
    test("reads a stored array and drops malformed entries", () => {
        const good = { id: "a", label: "a", origin, token: null, pairedAt: "p" };
        expect(parseSavedMachines(JSON.stringify([good, { id: 1 }, null]))).toEqual([good]);
    });
    test("unreadable or missing data gives an empty list", () => {
        expect(parseSavedMachines(null)).toEqual([]);
        expect(parseSavedMachines("{not json")).toEqual([]);
        expect(parseSavedMachines('{"a":1}')).toEqual([]);
    });
});

describe("machineOfPush", () => {
    const list = ["a", "b"].reduce(
        (all, id) =>
            upsertMachine(all, {
                id,
                label: id,
                origin: `https://${id}.ts.net`,
                token: `pair-${id}.secret`,
                pairedAt: "",
            }),
        empty,
    );

    test("finds the machine by the public part of its token", () => {
        expect(machineOfPush(list.machines, { device: "pair-b" })?.id).toBe("b");
    });

    test("gives null for a pairing that is gone, or only looks alike", () => {
        expect(machineOfPush(list.machines, { device: "pair" })).toBeNull();
        expect(machineOfPush(list.machines, { device: "pair-b.secret" })).toBeNull();
        expect(machineOfPush(markRevoked(list, "b").machines, { device: "pair-b" })).toBeNull();
    });
});
