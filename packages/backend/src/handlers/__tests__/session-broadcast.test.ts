import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "fs/promises";
import { MSG, type SdkBroadcastResponse, type SdkBroadcastTargetsResponse } from "@taskflow/shared";
import { createSdkSessionHarness } from "../../../tests/fake-sdk";
import type { ClientContext } from "../../ws/router";
import { createMobileWsGuard } from "../../ws/mobile-policy";

const DESKTOP: ClientContext = { clientId: "ui", principal: "local" };
const PHONE: ClientContext = { clientId: "m1", principal: "mobile", mobileSessionId: "mob-1" };

let h: Awaited<ReturnType<typeof createSdkSessionHarness>>;
let projectId: string;

beforeEach(async () => {
    h = await createSdkSessionHarness("taskflow-broadcast-");
    projectId = (await h.store.addProject({ name: "proj", path: h.projectPath })).id;
});

afterEach(async () => {
    await h.sdkManager.stopAllSessions();
    await rm(h.tempDir, { recursive: true, force: true });
});

type LaunchOptions = Parameters<typeof h.lifecycle.createSession>[0];

const launch = (label: string, opts: Partial<LaunchOptions> = {}) =>
    h.lifecycle.createSession({
        owner: { projectId },
        type: "claude",
        mode: "sdk",
        label,
        ...opts,
    });

async function count(ctx = DESKTOP): Promise<number> {
    const response = (await h.router.handle(
        MSG.SDK_BROADCAST_TARGETS,
        {},
        ctx,
    )) as SdkBroadcastTargetsResponse;
    return response.count;
}

const broadcast = (broadcastId: string, ctx = DESKTOP) =>
    h.router.handle(
        MSG.SDK_BROADCAST,
        { broadcastId, text: "stop" },
        ctx,
    ) as Promise<SdkBroadcastResponse>;

/** How many chats were given the message so far. */
const delivered = () =>
    h.driver.instances.flatMap(({ handle }) => handle.prompts).filter((text) => text === "stop")
        .length;

test("reaches the chats the owner sees, from the desktop and from a phone", async () => {
    await launch("One");
    await launch("Two", { owner: { master: true } });
    await launch("Schedule", { internal: true });
    expect(await count()).toBe(2);
    expect(await broadcast("b-1")).toEqual({
        sent: 2,
        queued: 0,
        restarting: false,
        paused: [],
        failed: [],
    });
    expect(delivered()).toBe(2);
    expect(await count(PHONE)).toBe(2);
});

test("leaves a chat to the one that started it, while that one runs", async () => {
    const lead = await launch("Lead");
    await launch("Helper", { startedBySessionId: lead });
    expect(await count()).toBe(1);
    await h.lifecycle.closeManagedSession(lead);
    expect(await count()).toBe(1);
    expect(await broadcast("b-1")).toMatchObject({ sent: 1, failed: [] });
    expect(delivered()).toBe(1);
});

test("a paired phone may broadcast, an unpaired one may not", async () => {
    const guard = createMobileWsGuard({
        taskStore: h.store,
        isMobileEnabled: () => true,
        isMobileSessionActive: (id) => id === "mob-1",
        isSessionMobileEligible: async () => false,
        isTerminalMobileEligible: async () => false,
        noteActivity: () => {},
    });
    for (const type of [MSG.SDK_BROADCAST_TARGETS, MSG.SDK_BROADCAST]) {
        await guard(type, {}, PHONE);
        let error: unknown;
        await guard(type, {}, { ...PHONE, mobileSessionId: "gone" }).catch((caught: unknown) => {
            error = caught;
        });
        expect(error).toBeInstanceOf(Error);
    }
});
