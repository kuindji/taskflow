import { describe, expect, test } from "bun:test";
import {
    MOBILE_PROTOCOL_MIN_SUPPORTED as MIN,
    MOBILE_PROTOCOL_VERSION as V,
    type SystemInfo,
} from "@taskflow/shared";
import { checkMobileProtocol } from "./protocol";

const base: SystemInfo = {
    editors: [],
    homedir: "/Users/me",
    schedulerEnabled: false,
    hostname: "studio",
};

function info(mobileProtocol?: SystemInfo["mobileProtocol"]): SystemInfo {
    return mobileProtocol ? { ...base, mobileProtocol } : base;
}

describe("checkMobileProtocol", () => {
    test("a backend without the field is outdated", () => {
        expect(checkMobileProtocol(info(), V)).toBe("backend-outdated");
    });

    test("the same version is ok", () => {
        expect(checkMobileProtocol(info({ current: V, minSupported: MIN }), V)).toBe("ok");
    });

    test("a newer backend that still supports the app suggests an update", () => {
        expect(checkMobileProtocol(info({ current: V + 1, minSupported: MIN }), V)).toBe(
            "update-suggested",
        );
    });

    test("a backend that dropped the app's version needs an app update", () => {
        expect(checkMobileProtocol(info({ current: V + 2, minSupported: V + 1 }), V)).toBe(
            "app-outdated",
        );
    });

    test("a backend older than the app can't serve it", () => {
        expect(checkMobileProtocol(info({ current: V - 1, minSupported: 1 }), V)).toBe(
            "backend-outdated",
        );
    });
});
