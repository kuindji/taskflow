import { describe, expect, it } from "bun:test";
import { MOBILE_PROTOCOL_MIN_SUPPORTED, MOBILE_PROTOCOL_VERSION, MSG } from "@taskflow/shared";
import type { SystemInfo } from "@taskflow/shared";
import { registerSystemHandlers } from "./system";
import { TestRouter } from "../../tests/test-router";

describe("system handlers", () => {
    it.each([
        [true, "main"],
        [false, "development"],
    ] as const)("reports schedulerEnabled=%s for a %s backend", async (schedulerEnabled) => {
        const router = new TestRouter();
        const editors = [
            {
                id: "vim",
                name: "Vim",
                command: "vim",
                type: "external" as const,
            },
        ];

        registerSystemHandlers({
            router,
            editors,
            homedir: "/home/tester",
            schedulerEnabled,
            hostname: "test-host",
            protocolVersion: 1,
            backendUid: "0123456789abcdef0123456789abcdef",
            os: "win32",
            mobileProtocol: {
                current: MOBILE_PROTOCOL_VERSION,
                minSupported: MOBILE_PROTOCOL_MIN_SUPPORTED,
            },
        });

        const result = (await router.handle(MSG.SYSTEM_INFO, {})) as SystemInfo;

        expect(result).toEqual({
            editors,
            homedir: "/home/tester",
            schedulerEnabled,
            hostname: "test-host",
            protocolVersion: 1,
            backendUid: "0123456789abcdef0123456789abcdef",
            os: "win32",
            mobileProtocol: {
                current: MOBILE_PROTOCOL_VERSION,
                minSupported: MOBILE_PROTOCOL_MIN_SUPPORTED,
            },
            media: { version: 1, attachments: true, htmlRender: true },
            terminals: { version: 1 },
        });
    });
});
