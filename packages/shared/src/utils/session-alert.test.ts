import { describe, expect, test } from "bun:test";

import type { PhoneAlertSettings } from "../types/mobile";
import type { ChatNotifications } from "../types/task";
import {
    alertTaskTitle,
    DEFAULT_PHONE_ALERT_SETTINGS,
    sessionAlertText,
    wantsSessionAlert,
    type SessionAlertKind,
} from "./session-alert";

const REQUESTS: SessionAlertKind[] = ["approval", "question", "plan"];
const KINDS: SessionAlertKind[] = [...REQUESTS, "waiting"];

const EVERYTHING: PhoneAlertSettings = { enabled: true, requests: true, finished: true };

describe("wantsSessionAlert", () => {
    test("by default nothing notifies until a chat is switched on", () => {
        expect(DEFAULT_PHONE_ALERT_SETTINGS).toEqual({
            enabled: false,
            requests: true,
            finished: false,
        });
        for (const kind of KINDS) {
            expect(wantsSessionAlert(DEFAULT_PHONE_ALERT_SETTINGS, undefined, kind)).toBe(false);
        }
    });

    test("a chat that is on notifies while the main switch is off, for the chosen kinds", () => {
        for (const kind of REQUESTS) {
            expect(wantsSessionAlert(DEFAULT_PHONE_ALERT_SETTINGS, "on", kind)).toBe(true);
        }
        expect(wantsSessionAlert(DEFAULT_PHONE_ALERT_SETTINGS, "on", "waiting")).toBe(false);
    });

    test("a chat that is off never notifies", () => {
        for (const kind of KINDS) expect(wantsSessionAlert(EVERYTHING, "off", kind)).toBe(false);
    });

    test("the kind switches apply to a chat that is on", () => {
        const finishedOnly: PhoneAlertSettings = { enabled: true, requests: false, finished: true };
        for (const kind of REQUESTS) {
            expect(wantsSessionAlert(finishedOnly, "on", kind)).toBe(false);
        }
        expect(wantsSessionAlert(finishedOnly, "on", "waiting")).toBe(true);
    });

    const chats: { chat: ChatNotifications | undefined; whenEnabled: boolean; whenOff: boolean }[] =
        [
            { chat: undefined, whenEnabled: true, whenOff: false },
            { chat: "on", whenEnabled: true, whenOff: true },
            { chat: "off", whenEnabled: false, whenOff: false },
        ];
    for (const { chat, whenEnabled, whenOff } of chats) {
        for (const kind of KINDS) {
            test(`chat ${chat ?? "default"}, ${kind}`, () => {
                const both = { requests: true, finished: true };
                expect(wantsSessionAlert({ enabled: true, ...both }, chat, kind)).toBe(whenEnabled);
                expect(wantsSessionAlert({ enabled: false, ...both }, chat, kind)).toBe(whenOff);
                const neither = { enabled: true, requests: false, finished: false };
                expect(wantsSessionAlert(neither, chat, kind)).toBe(false);
            });
        }
    }
});

describe("sessionAlertText", () => {
    test("names the agent, what it needs, and the workspace", () => {
        const text = (kind: SessionAlertKind) => sessionAlertText("claude", "Work on TSK-60", kind);
        expect(text("approval")).toBe("Claude needs approval in Work on TSK-60");
        expect(text("question")).toBe("Claude has a question in Work on TSK-60");
        expect(text("plan")).toBe("Claude has a plan ready in Work on TSK-60");
        expect(text("waiting")).toBe("Claude is waiting for you in Work on TSK-60");
        expect(sessionAlertText("opencode", "x", "approval")).toBe("OpenCode needs approval in x");
    });

    test("names a session that is not an agent", () => {
        expect(sessionAlertText("shell", "x", "waiting")).toBe("Terminal is waiting for you in x");
    });

    test("cuts a long title", () => {
        const text = sessionAlertText("claude", "a".repeat(300), "approval");
        expect(text).toHaveLength(178);
        expect(text.startsWith("Claude needs approval in aaa")).toBe(true);
        expect(text.endsWith("a…")).toBe(true);
    });

    test("never cuts through a surrogate pair", () => {
        // One of the two lands the cut in the middle of an emoji.
        for (const title of ["😀".repeat(150), `a${"😀".repeat(150)}`]) {
            const text = sessionAlertText("claude", title, "approval");
            expect(text.length).toBeLessThanOrEqual(178);
            expect(text.endsWith("😀…")).toBe(true);
        }
    });
});

describe("alertTaskTitle", () => {
    test("uses the trimmed title", () => {
        expect(alertTaskTitle({ title: "  Fix login " })).toBe("Fix login");
    });

    test("never falls back to the description, which can be the prompt", () => {
        const task = { title: "  ", description: "delete the production database" };
        expect(alertTaskTitle(task)).toBe("an untitled task");
    });
});
