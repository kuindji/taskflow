import { describe, expect, test } from "bun:test";
import type { SdkPendingRequest } from "@taskflow/shared";

import { requestToFocus, sessionOpenAction } from "./session-nav";

const request = (requestId: string): SdkPendingRequest => ({
    requestId,
    sessionId: "s",
    turnId: "t",
    kind: "approval",
    requestKind: "command",
    title: "x",
    createdAt: "x",
    options: ["allow_once", "deny"],
});

describe("sessionOpenAction", () => {
    test("from the sidebar alone it resets to sidebar + session", () => {
        expect(sessionOpenAction([{ name: "Home" }], "A")).toBe("reset");
    });
    test("when the top route already shows the session it does nothing", () => {
        expect(
            sessionOpenAction([{ name: "Home" }, { name: "Session", sessionId: "A" }], "A"),
        ).toBe("none");
    });
    test("with another screen on top of the session it resets, so Back returns to the sidebar", () => {
        expect(
            sessionOpenAction(
                [{ name: "Home" }, { name: "Session", sessionId: "A" }, { name: "Pair" }],
                "B",
            ),
        ).toBe("reset");
        expect(
            sessionOpenAction(
                [{ name: "Home" }, { name: "Session", sessionId: "A" }, { name: "Pair" }],
                "A",
            ),
        ).toBe("reset");
    });
    test("from Archived or another chat it resets", () => {
        expect(sessionOpenAction([{ name: "Home" }, { name: "Archived" }], "B")).toBe("reset");
        expect(
            sessionOpenAction([{ name: "Home" }, { name: "Session", sessionId: "A" }], "B"),
        ).toBe("reset");
    });
});

describe("requestToFocus", () => {
    test("is null when the request isn't pending", () => {
        expect(requestToFocus("r2", [request("r1")])).toBeNull();
        expect(requestToFocus(null, [request("r1")])).toBeNull();
    });
    test("is the id when it is pending", () => {
        expect(requestToFocus("r2", [request("r1"), request("r2")])).toBe("r2");
    });
});
