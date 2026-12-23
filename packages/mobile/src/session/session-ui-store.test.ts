import { afterEach, expect, test } from "bun:test";

import { sessionUi } from "./session-ui-store";

afterEach(() => sessionUi.clearAll());

test("clear forgets one session's state", () => {
    sessionUi.setSending("k1", true);
    sessionUi.setSending("k2", true);
    sessionUi.clear("k1");
    expect(sessionUi.isSending("k1")).toBe(false);
    expect(sessionUi.isSending("k2")).toBe(true);
});

test("isSending reads the live sending flag", () => {
    expect(sessionUi.isSending("k1")).toBe(false);
    sessionUi.setSending("k1", true);
    expect(sessionUi.isSending("k1")).toBe(true);
    expect(sessionUi.isSending("k2")).toBe(false);
    sessionUi.setSending("k1", false);
    expect(sessionUi.isSending("k1")).toBe(false);
});
