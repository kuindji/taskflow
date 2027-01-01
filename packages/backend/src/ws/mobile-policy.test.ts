import { describe, expect, test } from "bun:test";
import { MSG, type Task } from "@taskflow/shared";
import type { TaskStore } from "../services/task-store";
import { expectRejects } from "../../tests/expect-rejects";
import {
    createMobileBroadcastFilter,
    createMobileWsGuard,
    isMobileHttpRouteAllowed,
    type MobileWsGuardDeps,
} from "./mobile-policy";
import type { ClientContext } from "./router";

const ctx: ClientContext = { clientId: "c1", principal: "mobile", mobileSessionId: "m1" };

/** A guard for which `s1` is a session of the given kind, or one the phone may not see. */
function createGuard(kind: "sdk" | "terminal" | null, deps: Partial<MobileWsGuardDeps> = {}) {
    return createMobileWsGuard({
        taskStore: {} as TaskStore,
        isMobileEnabled: () => true,
        isMobileSessionActive: () => true,
        isSessionMobileEligible: async () => kind === "sdk",
        isTerminalMobileEligible: async () => kind === "terminal",
        noteActivity: () => {},
        ...deps,
    });
}
const guard = createGuard(null);

test("a phone may answer a request over HTTP, and only once it is paired", () => {
    const path = "/api/mobile/requests/answer";
    expect(isMobileHttpRouteAllowed("POST", path, "mobile")).toBe(true);
    expect(isMobileHttpRouteAllowed("GET", path, "mobile")).toBe(false);
    expect(isMobileHttpRouteAllowed("POST", `${path}/x`, "mobile")).toBe(false);
    expect(isMobileHttpRouteAllowed("POST", path, "mobile-public")).toBe(false);
});

describe("mobile WS allowlist", () => {
    test("git writes and diff reads are rejected", async () => {
        for (const type of [
            MSG.GIT_STAGE,
            MSG.GIT_UNSTAGE,
            MSG.GIT_COMMIT,
            MSG.GIT_PUSH,
            MSG.GIT_DIFF_FILE,
            MSG.GIT_DIFF_FILE_CONTENT,
            MSG.GIT_BRANCH_STATES,
            MSG.GIT_BRANCH_DELETE_PREVIEW,
            MSG.GIT_BRANCH_DELETE,
        ]) {
            await expectRejects(guard(type, {}, ctx), /not permitted for mobile/);
        }
    });

    test("agent CLI updates are for the desktop only", async () => {
        for (const type of [MSG.PROVIDER_UPDATES_LIST, MSG.PROVIDER_UPDATE, MSG.CLAUDE_SDK_INFO]) {
            await expectRejects(guard(type, {}, ctx), /not permitted for mobile/);
        }
        const reachesMobile = createMobileBroadcastFilter(
            () => true,
            () => true,
        );
        expect(reachesMobile({ type: MSG.PROVIDER_UPDATES_LIST, payload: {} }, ctx)).toBe(false);
        expect(reachesMobile({ type: MSG.CLAUDE_SDK_INFO, payload: {} }, ctx)).toBe(false);
    });

    test("SDK visits are session-scoped: they need a sessionId the phone may see", async () => {
        await expectRejects(guard(MSG.SDK_SESSION_VISIT, { outcome: "o1" }, ctx));
        const eligible = createGuard("sdk");
        await eligible(MSG.SDK_SESSION_VISIT, { sessionId: "s1", outcome: "o1" }, ctx);
        await expectRejects(guard(MSG.SDK_SESSION_VISIT, { sessionId: "s1", outcome: "o1" }, ctx));
    });

    test("agent commands and previous opening messages are session-scoped", async () => {
        const eligible = createGuard("sdk");
        for (const type of [MSG.SDK_SESSION_COMMANDS, MSG.SDK_SESSION_STARTERS]) {
            await expectRejects(guard(type, {}, ctx), /sessionId/);
            await expectRejects(guard(type, { sessionId: "s1" }, ctx), /not accessible/);
            await eligible(type, { sessionId: "s1" }, ctx);
        }
    });

    test("a chat's notification setting is session-scoped", async () => {
        const eligible = createGuard("sdk");
        const type = MSG.SESSION_SET_NOTIFICATIONS;
        await expectRejects(guard(type, { notifications: "on" }, ctx), /sessionId/);
        await expectRejects(guard(type, { sessionId: "s1" }, ctx), /not accessible/);
        await eligible(type, { sessionId: "s1", notifications: "on" }, ctx);
    });

    test("attachment uploads and discards are session-scoped", async () => {
        const eligible = createGuard("sdk");
        for (const type of [MSG.ATTACHMENT_UPLOAD_CREATE, MSG.ATTACHMENT_DISCARD]) {
            await expectRejects(guard(type, {}, ctx), /sessionId/);
            await expectRejects(guard(type, { sessionId: "s1" }, ctx), /not accessible/);
            await eligible(type, { sessionId: "s1" }, ctx);
        }
    });

    test("themes, git status and the branch list are allowed", async () => {
        await guard(MSG.THEMES_LIST, {}, ctx);
        await guard(MSG.GIT_STATUS, {}, ctx);
        await guard(MSG.GIT_BRANCHES, { projectId: "p1" }, ctx);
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

    test("what needs a running terminal is checked where it is used, history here", async () => {
        for (const type of [
            MSG.TERMINAL_ATTACH,
            MSG.TERMINAL_DETACH,
            MSG.SESSION_SNAPSHOT,
            MSG.SESSION_INPUT,
        ]) {
            await guard(type, { sessionId: "s1" }, ctx);
            await expectRejects(guard(type, {}, ctx), /sessionId/);
        }
        await createGuard("terminal")(MSG.SESSION_HISTORY, { sessionId: "s1" }, ctx);
        for (const kind of ["sdk", null] as const) {
            await expectRejects(
                createGuard(kind)(MSG.SESSION_HISTORY, { sessionId: "s1" }, ctx),
                /not accessible/,
            );
        }
        await expectRejects(
            createGuard("terminal")(MSG.TERMINAL_RESIZE, { sessionId: "s1" }, ctx),
            /not permitted/,
        );
    });

    test("SDK messages are refused for a terminal", async () => {
        await expectRejects(
            createGuard("terminal")(MSG.SDK_SESSION_PROMPT, { sessionId: "s1" }, ctx),
            /not accessible/,
        );
    });

    test("every message of a paired phone shows that it is there", async () => {
        const seen: string[] = [];
        const noteActivity = (clientId: string) => void seen.push(clientId);
        const watching = createGuard(null, { noteActivity });
        await watching(MSG.SYSTEM_INFO, {}, ctx);
        await watching(MSG.SETTINGS_UPDATE, {}, ctx).catch(() => undefined);
        await watching(MSG.SETTINGS_UPDATE, {}, { clientId: "desktop", principal: "local" });
        expect(seen).toEqual(["c1", "c1"]);
        const unpaired = createGuard(null, { noteActivity, isMobileSessionActive: () => false });
        await expectRejects(unpaired(MSG.SYSTEM_INFO, {}, ctx), /revoked/);
        expect(seen).toHaveLength(2);
    });

    test("terminal output needs both a visible session and an attached phone", () => {
        const reaches = (isVisible: boolean, isAttached: boolean) =>
            createMobileBroadcastFilter(
                () => isVisible,
                (clientId, sessionId) => isAttached && clientId === "c1" && sessionId === "s1",
            );
        for (const type of [MSG.TERMINAL_OUTPUT, MSG.TERMINAL_GRID]) {
            const event = { type, payload: { sessionId: "s1" } };
            expect(reaches(true, true)(event, ctx)).toBe(true);
            expect(reaches(true, false)(event, ctx)).toBe(false);
            expect(reaches(false, true)(event, ctx)).toBe(false);
            expect(reaches(true, true)(event, { clientId: "c2" })).toBe(false);
        }
    });

    test("resume, rename and close take a session of either kind", async () => {
        for (const type of [MSG.SESSION_RESUME, MSG.SESSION_RENAME, MSG.SESSION_CLOSE]) {
            await createGuard("sdk")(type, { sessionId: "s1" }, ctx);
            await createGuard("terminal")(type, { sessionId: "s1" }, ctx);
            await expectRejects(guard(type, { sessionId: "s1" }, ctx), /not accessible/);
        }
    });

    test("a phone may collapse a task, but not change anything else in it", async () => {
        const records: Record<string, Partial<Task>> = {
            t1: { id: "t1", status: "active" },
            sub: { id: "sub", status: "active", parentId: "t1" },
            old: { id: "old", status: "archived" },
        };
        const read: string[] = [];
        const taskStore = {
            getTask: (id: string) => {
                read.push(id);
                return Promise.resolve(records[id] ?? null);
            },
        } as unknown as TaskStore;
        const guard = createGuard(null, { taskStore });
        await guard(MSG.TASK_UPDATE, { id: "t1", collapsed: true }, ctx);
        await guard(MSG.TASK_UPDATE, { id: "t1", collapsed: false }, ctx);
        for (const id of ["sub", "gone", "old", "../archive/t2", "../tasks/t1", ""]) {
            await expectRejects(
                guard(MSG.TASK_UPDATE, { id, collapsed: true }, ctx),
                /Task is not active/,
            );
        }
        // A path isn't even looked up.
        expect(read).toEqual(["t1", "t1", "sub", "gone", "old"]);
        for (const payload of [
            { id: "t1" },
            { collapsed: true },
            { id: "t1", collapsed: "yes" },
            { id: "t1", title: "New" },
            { id: "t1", collapsed: true, worktree: { enabled: false } },
        ]) {
            await expectRejects(guard(MSG.TASK_UPDATE, payload, ctx), /only collapse or expand/);
        }
    });

    test("a phone may list actions, but not change them or run flows and schedules", async () => {
        await guard(MSG.FLOW_ACTIONS_LIST, {}, ctx);
        for (const type of [
            MSG.FLOW_ACTION_SAVE,
            MSG.FLOW_ACTION_DELETE,
            MSG.FLOW_START,
            MSG.SCHEDULE_TRIGGER,
        ]) {
            await expectRejects(guard(type, {}, ctx), /not permitted for mobile/);
        }
    });
});
