import { describe, expect, test } from "bun:test";

import { isChatCurrent, isSessionOnScreen, shouldVisitSession } from "./session-visit";

type SessionVisitInput = Parameters<typeof shouldVisitSession>[0];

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

describe("isSessionOnScreen", () => {
    test("also without an unseen outcome", () => {
        expect(isSessionOnScreen({ ...visible, outcome: undefined })).toBe(true);
    });
    test("not behind a sheet", () => {
        expect(isSessionOnScreen({ ...visible, obscured: true })).toBe(false);
    });
});

describe("isChatCurrent", () => {
    const current = {
        initialLoaded: true,
        view: "chat" as const,
        connectionState: "ready" as const,
        synced: true,
    };

    test("a loaded, synced chat is current", () => {
        expect(isChatCurrent(current)).toBe(true);
    });
    test("not while the app's first load still shows Loading…", () => {
        expect(isChatCurrent({ ...current, initialLoaded: false })).toBe(false);
    });
    test("not while a reconnect's resubscribe hasn't landed (cached chat)", () => {
        expect(isChatCurrent({ ...current, synced: false })).toBe(false);
    });
    test("not for a starting view or a loading snapshot", () => {
        expect(isChatCurrent({ ...current, view: "starting" })).toBe(false);
        expect(isChatCurrent({ ...current, connectionState: "loading" })).toBe(false);
    });
});
