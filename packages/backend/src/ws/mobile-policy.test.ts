import { describe, test } from "bun:test";
import { MSG } from "@taskflow/shared";
import type { TaskStore } from "../services/task-store";
import { expectRejects } from "../../tests/expect-rejects";
import { createMobileWsGuard } from "./mobile-policy";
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
});
