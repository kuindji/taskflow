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

    test("themes and git status are allowed", async () => {
        await guard(MSG.THEMES_LIST, {}, ctx);
        await guard(MSG.GIT_STATUS, {}, ctx);
    });
});
