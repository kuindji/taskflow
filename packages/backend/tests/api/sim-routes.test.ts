import { describe, expect, test } from "bun:test";
import type { SimDeviceInfo, SimTab } from "@taskflow/shared";
import { ApiRouter } from "../../src/api/router";
import { registerSimRoutes } from "../../src/api/routes/sim-routes";
import type { SimTabService } from "../../src/services/sim/sim-tab-service";
import { SimTabConflictError, SimUnavailableError } from "../../src/services/sim/types";

describe("registerSimRoutes", () => {
    const sampleTab: SimTab = {
        id: "tab-1",
        scope: { kind: "task", taskId: "task-9" },
        platform: "ios",
        label: "iPhone 18",
        deviceName: "iPhone 18",
        deviceTarget: "UDID-1",
        deviceId: "UDID-1",
        state: "ready",
        width: 440,
        height: 960,
        rotation: 0,
        createdAt: "2026-12-11T00:00:00.000Z",
    };

    function setup(overrides?: Partial<SimTabService>) {
        const apiRouter = new ApiRouter();
        const service = {
            listDevices: async (platform?: string): Promise<SimDeviceInfo[]> =>
                [
                    { platform: "ios" as const, id: "UDID-1", name: "iPhone 18", state: "shutdown" as const },
                    { platform: "android" as const, id: "Pixel", name: "Pixel", state: "shutdown" as const },
                ].filter((d) => !platform || d.platform === platform),
            open: async () => sampleTab,
            list: () => ({ tabs: [sampleTab] }),
            close: async (id: string) => id === "tab-1",
            ...overrides,
        } as unknown as SimTabService;
        registerSimRoutes({ apiRouter, simTabService: service });
        return apiRouter;
    }

    test("handles devices, open, list, close, and error status codes", async () => {
        const router = setup();

        const devRes = await router.handle(new Request("http://127.0.0.1/api/sim/devices?platform=ios"));
        expect(devRes?.status).toBe(200);
        expect(((await devRes!.json()) as { devices: SimDeviceInfo[] }).devices).toHaveLength(1);

        const badPlatform = await router.handle(new Request("http://127.0.0.1/api/sim/devices?platform=web"));
        expect(badPlatform?.status).toBe(400);

        const openRes = await router.handle(
            new Request("http://127.0.0.1/api/sim/tabs", {
                method: "POST",
                headers: { "content-type": "application/json", "x-taskflow-task-id": "task-9" },
                body: JSON.stringify({ platform: "ios", device: "UDID-1" }),
            }),
        );
        expect(openRes?.status).toBe(201);
        expect(((await openRes!.json()) as { tab: SimTab }).tab.id).toBe("tab-1");

        const listRes = await router.handle(
            new Request("http://127.0.0.1/api/sim/tabs", {
                headers: { "x-taskflow-task-id": "task-9" },
            }),
        );
        expect(listRes?.status).toBe(200);

        const closeOk = await router.handle(
            new Request("http://127.0.0.1/api/sim/tabs/tab-1", { method: "DELETE" }),
        );
        expect(closeOk?.status).toBe(200);

        const closeMissing = await router.handle(
            new Request("http://127.0.0.1/api/sim/tabs/nope", { method: "DELETE" }),
        );
        expect(closeMissing?.status).toBe(404);

        const conflictRouter = setup({
            open: async () => {
                throw new SimTabConflictError("Already open");
            },
        });
        const conflictRes = await conflictRouter.handle(
            new Request("http://127.0.0.1/api/sim/tabs", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ platform: "ios", device: "UDID-1" }),
            }),
        );
        expect(conflictRes?.status).toBe(409);

        const unavailRouter = setup({
            open: async () => {
                throw new SimUnavailableError("No helper");
            },
        });
        const unavailRes = await unavailRouter.handle(
            new Request("http://127.0.0.1/api/sim/tabs", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ platform: "ios", device: "UDID-1" }),
            }),
        );
        expect(unavailRes?.status).toBe(503);
    });
});
