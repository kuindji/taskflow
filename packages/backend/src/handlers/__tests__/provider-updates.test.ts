import { describe, expect, test } from "bun:test";
import { MSG, type ProviderUpdatePayload, type ProviderUpdatesListPayload } from "@taskflow/shared";
import { expectRejects } from "../../../tests/expect-rejects";
import { TestRouter } from "../../../tests/test-router";
import { registerProviderUpdateHandlers } from "../provider-updates";

function setup() {
    const router = new TestRouter();
    const lists: (ProviderUpdatesListPayload | undefined)[] = [];
    const updates: ProviderUpdatePayload[] = [];
    registerProviderUpdateHandlers({
        router,
        claudeSdkInfo: () => Promise.resolve({ version: "0.3.360", builtIn: false }),
        providerUpdates: {
            list(options) {
                lists.push(options);
                return Promise.resolve({ providers: [] });
            },
            update(payload) {
                updates.push(payload);
                return Promise.resolve({ ok: true });
            },
        },
    });
    return { router, lists, updates };
}

describe("provider update handlers", () => {
    test("list, with a recheck only when asked for one", async () => {
        const { router, lists } = setup();
        expect(await router.handle(MSG.PROVIDER_UPDATES_LIST, {})).toEqual({ providers: [] });
        await router.handle(MSG.PROVIDER_UPDATES_LIST, undefined);
        await router.handle(MSG.PROVIDER_UPDATES_LIST, { recheck: "yes" });
        await router.handle(MSG.PROVIDER_UPDATES_LIST, { recheck: true });
        expect(lists.map((options) => options?.recheck)).toEqual([false, false, false, true]);
    });

    test("tell which Claude SDK new sessions use", async () => {
        const { router } = setup();
        expect(await router.handle(MSG.CLAUDE_SDK_INFO, {})).toEqual({
            version: "0.3.360",
            builtIn: false,
        });
    });

    test("update a known agent", async () => {
        const { router, updates } = setup();
        const payload = { type: "kimi", confirmedSessions: 2 };
        expect(await router.handle(MSG.PROVIDER_UPDATE, payload)).toEqual({ ok: true });
        expect(updates).toEqual([{ type: "kimi", confirmedSessions: 2 }]);
    });

    test.each([
        undefined,
        {},
        { type: "shell", confirmedSessions: 0 },
        { type: "kimi" },
        { type: "kimi", confirmedSessions: -1 },
        { type: "kimi", confirmedSessions: 0.5 },
        { type: "kimi", confirmedSessions: "0" },
    ])("refuse to update for %p", async (payload) => {
        const { router, updates } = setup();
        await expectRejects(router.handle(MSG.PROVIDER_UPDATE, payload), /Field/);
        expect(updates).toEqual([]);
    });
});
