import { describe, expect, test } from "bun:test";

import { requestToFocus, stackBelowRestored, sessionOpenAction } from "./session-nav";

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
    test("is null when the request isn't open", () => {
        expect(requestToFocus("r2", ["r1"])).toBeNull();
        expect(requestToFocus(null, ["r1"])).toBeNull();
    });
    test("is the id when it is open", () => {
        expect(requestToFocus("r2", ["r1", "r2"])).toBe("r2");
    });
});

describe("stackBelowRestored", () => {
    const home = { name: "Home" };
    const chats = { name: "Chats" };
    const session = (sessionId: string) => ({ name: "Session", sessionId });

    test("the chat replaces the list, so Back returns to where the list was opened", () => {
        expect(stackBelowRestored([home, chats], "A")).toEqual([home]);
        expect(stackBelowRestored([home, session("A"), chats], "B")).toEqual([home, session("A")]);
    });

    test("the restored chat is not in the stack a second time", () => {
        expect(stackBelowRestored([home, session("A"), chats], "A")).toEqual([home]);
    });
});
