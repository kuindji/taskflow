import { expect, test } from "bun:test";

import type { ConnectionState } from "./connection-controller";
import { homeChrome } from "./home-tabs";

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
