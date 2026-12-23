import { describe, expect, test } from "bun:test";
import { MSG } from "@taskflow/shared";
import type { TaskStore } from "../services/task-store";
import { expectRejects } from "../../tests/expect-rejects";
import { createMobileBroadcastFilter, createMobileWsGuard } from "./mobile-policy";
import type { ClientContext } from "./router";

const guard = createMobileWsGuard({
    taskStore: {} as TaskStore,
    isMobileEnabled: () => true,
    isMobileSessionActive: () => true,
    isSessionMobileEligible: async () => false,
});
const ctx: ClientContext = { clientId: "c1", principal: "mobile", mobileSessionId: "m1" };

describe("mobile WS allowlist", () => {
    test("git writes and diff reads are rejected", async () => {
        for (const type of [
            MSG.GIT_STAGE,
            MSG.GIT_UNSTAGE,
            MSG.GIT_COMMIT,
            MSG.GIT_PUSH,
            MSG.GIT_DIFF_FILE,
            MSG.GIT_DIFF_FILE_CONTENT,
        ]) {
            await expectRejects(guard(type, {}, ctx), /not permitted for mobile/);
        }
    });

    test("agent CLI updates are for the desktop only", async () => {
        for (const type of [MSG.PROVIDER_UPDATES_LIST, MSG.PROVIDER_UPDATE, MSG.CLAUDE_SDK_INFO]) {
            await expectRejects(guard(type, {}, ctx), /not permitted for mobile/);
        }
        const reachesMobile = createMobileBroadcastFilter(() => true);
        expect(reachesMobile({ type: MSG.PROVIDER_UPDATES_LIST, payload: {} })).toBe(false);
        expect(reachesMobile({ type: MSG.CLAUDE_SDK_INFO, payload: {} })).toBe(false);
    });

    test("SDK visits are session-scoped: they need a sessionId the phone may see", async () => {
        await expectRejects(guard(MSG.SDK_SESSION_VISIT, { outcome: "o1" }, ctx));
        const eligible = createMobileWsGuard({
            taskStore: {} as TaskStore,
            isMobileEnabled: () => true,
            isMobileSessionActive: () => true,
            isSessionMobileEligible: async () => true,
        });
        await eligible(MSG.SDK_SESSION_VISIT, { sessionId: "s1", outcome: "o1" }, ctx);
        await expectRejects(guard(MSG.SDK_SESSION_VISIT, { sessionId: "s1", outcome: "o1" }, ctx));
    });

    test("agent commands are session-scoped", async () => {
        const eligible = createMobileWsGuard({
            taskStore: {} as TaskStore,
            isMobileEnabled: () => true,
            isMobileSessionActive: () => true,
            isSessionMobileEligible: async () => true,
        });
        await expectRejects(guard(MSG.SDK_SESSION_COMMANDS, {}, ctx), /sessionId/);
        await expectRejects(
            guard(MSG.SDK_SESSION_COMMANDS, { sessionId: "s1" }, ctx),
            /not accessible/,
        );
        await eligible(MSG.SDK_SESSION_COMMANDS, { sessionId: "s1" }, ctx);
    });

    test("a chat's notification setting is session-scoped", async () => {
        const eligible = createMobileWsGuard({
            taskStore: {} as TaskStore,
            isMobileEnabled: () => true,
            isMobileSessionActive: () => true,
            isSessionMobileEligible: async () => true,
        });
        const type = MSG.SESSION_SET_NOTIFICATIONS;
        await expectRejects(guard(type, { notifications: "on" }, ctx), /sessionId/);
        await expectRejects(guard(type, { sessionId: "s1" }, ctx), /not accessible/);
        await eligible(type, { sessionId: "s1", notifications: "on" }, ctx);
    });

    test("attachment uploads and discards are session-scoped", async () => {
        const eligible = createMobileWsGuard({
            taskStore: {} as TaskStore,
            isMobileEnabled: () => true,
            isMobileSessionActive: () => true,
            isSessionMobileEligible: async () => true,
        });
        for (const type of [MSG.ATTACHMENT_UPLOAD_CREATE, MSG.ATTACHMENT_DISCARD]) {
            await expectRejects(guard(type, {}, ctx), /sessionId/);
            await expectRejects(guard(type, { sessionId: "s1" }, ctx), /not accessible/);
            await eligible(type, { sessionId: "s1" }, ctx);
        }
    });

    test("themes and git status are allowed", async () => {
        await guard(MSG.THEMES_LIST, {}, ctx);
        await guard(MSG.GIT_STATUS, {}, ctx);
    });

    test("usage limits are allowed", async () => {
        await guard(MSG.USAGE_LIMITS_GET, {}, ctx);
    });

    test("a phone may register for notifications", async () => {
        await guard(MSG.MOBILE_PUSH_REGISTER, {}, ctx);
    });

    test("the push key is for the desktop only", async () => {
        for (const type of [
            MSG.PUSH_KEY_STATUS,
            MSG.PUSH_KEY_SET,
            MSG.PUSH_KEY_REMOVE,
            MSG.PUSH_TEST,
        ]) {
            await expectRejects(guard(type, {}, ctx), /not permitted for mobile/);
        }
    });
});
