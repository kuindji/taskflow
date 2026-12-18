import { describe, expect, test } from "bun:test";

import { shouldVisitSession, type SessionVisitInput } from "./session-visit";

const visible: SessionVisitInput = {
    outcome: "o1",
    mode: "sdk",
    state: "live",
    screenFocused: true,
    appActive: true,
    obscured: false,
    connected: true,
    chatReady: true,
};

describe("shouldVisitSession", () => {
    test("a visible, live SDK session with an unseen outcome is visited", () => {
        expect(shouldVisitSession(visible)).toBe(true);
    });

    const flips: Array<[string, Partial<SessionVisitInput>]> = [
        ["a CLI session", { mode: "cli" }],
        ["an interrupted session", { state: "interrupted" }],
        ["a resuming session", { state: "resuming" }],
        ["no unseen outcome", { outcome: undefined }],
        ["an unfocused screen", { screenFocused: false }],
        ["a sheet over the session", { obscured: true }],
        ["the app in the background", { appActive: false }],
        ["no connection", { connected: false }],
        ["a chat that isn't ready", { chatReady: false }],
    ];
    for (const [name, flip] of flips) {
        test(`${name} is not visited`, () => {
            expect(shouldVisitSession({ ...visible, ...flip })).toBe(false);
        });
    }
});
