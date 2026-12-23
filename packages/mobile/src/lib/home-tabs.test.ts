import { expect, test } from "bun:test";

import type { ConnectionState } from "./connection-controller";
import { homeChrome, startsConnection } from "./home-tabs";
import type { SavedMachine } from "./machines";

const EXPECTED: Record<ConnectionState["kind"], ReturnType<typeof homeChrome>> = {
    starting: "blank",
    "no-machines": "pair",
    connecting: "tabs",
    connected: "tabs",
    unreachable: "tabs",
    revoked: "tabs",
    incompatible: "tabs",
};

for (const [kind, chrome] of Object.entries(EXPECTED)) {
    test(`homeChrome: ${kind} shows ${chrome}`, () => {
        expect(homeChrome(kind as ConnectionState["kind"])).toBe(chrome);
    });
}

const machine = (id: string): SavedMachine => ({
    id,
    label: id,
    origin: `https://${id}.example`,
    token: "token",
    pairedAt: "2026-12-22T00:00:00.000Z",
});
const connecting = (id: string): ConnectionState => ({ kind: "connecting", machine: machine(id) });
const revoked = (id: string): ConnectionState => ({ kind: "revoked", machine: machine(id) });
const incompatible = (id: string): ConnectionState => ({
    kind: "incompatible",
    machine: machine(id),
    verdict: "app-outdated",
});

// None of these had a live client before, so the navigator isn't reset for them.
test("startsConnection: removing a revoked machine moves on to the next one", () => {
    expect(startsConnection(revoked("a"), connecting("b"))).toBe(true);
    expect(startsConnection(revoked("a"), revoked("b"))).toBe(true);
});

test("startsConnection: pairing again, or the first machine after removing the last", () => {
    expect(startsConnection(revoked("a"), connecting("a"))).toBe(true);
    expect(startsConnection(incompatible("a"), connecting("a"))).toBe(true);
    expect(startsConnection({ kind: "no-machines" }, connecting("a"))).toBe(true);
});

test("startsConnection: one machine's own changes keep the tab", () => {
    expect(startsConnection(connecting("a"), connecting("a"))).toBe(false);
    expect(startsConnection(connecting("a"), incompatible("a"))).toBe(false);
    expect(startsConnection(connecting("a"), revoked("a"))).toBe(false);
    expect(startsConnection(revoked("a"), { kind: "no-machines" })).toBe(false);
});
