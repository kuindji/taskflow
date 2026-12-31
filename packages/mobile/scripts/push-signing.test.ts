import { describe, expect, it } from "bun:test";

import { checkPushSigning } from "./push-signing";

const APP = "TEAM123456.com.example.app";
const PUSH = `${APP}.push`;

function plist(values: Record<string, string | string[]>): string {
    const entries = Object.entries(values).map(([key, value]) => {
        const text = (item: string) => `<string>${item}</string>`;
        const body =
            typeof value === "string" ? text(value) : `<array>${value.map(text).join("")}</array>`;
        return `<key>${key}</key>${body}`;
    });
    return `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "https://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict>${entries.join("")}</dict></plist>`;
}

function app(groups: string[], more: Record<string, string> = {}): string {
    return plist({
        "application-identifier": APP,
        "aps-environment": "production",
        "keychain-access-groups": groups,
        ...more,
    });
}

function extension(groups: string[]): string {
    return plist({
        "application-identifier": `${APP}.notifications`,
        "keychain-access-groups": groups,
    });
}

const GOOD = {
    app: app([APP, PUSH]),
    extensions: [extension([PUSH])],
    pushKeyGroup: PUSH,
};

// Reading a plist uses a macOS tool, as every iOS build does.
describe.skipIf(process.platform !== "darwin")("checkPushSigning", () => {
    it("accepts the app with its extension", async () => {
        await checkPushSigning(GOOD);
    });

    const WRONG_GROUPS = "The app's Keychain groups are wrong";
    const WRONG_EXTENSION = "The notification extension's Keychain groups are wrong";
    const cases: [string, Partial<typeof GOOD>, string][] = [
        ["no aps-environment", { app: extension([APP, PUSH]) }, "aps-environment"],
        ["no extension", { extensions: [] }, "The notification extension is missing"],
        ["the shared group first", { app: app([PUSH, APP]) }, WRONG_GROUPS],
        ["no shared group", { app: app([APP]) }, WRONG_GROUPS],
        ["another group beside them", { app: app([APP, PUSH, `${APP}.more`]) }, WRONG_GROUPS],
        [
            "an extension with the app's group",
            { extensions: [extension([PUSH, APP])] },
            WRONG_EXTENSION,
        ],
        ["an extension without groups", { extensions: [extension([])] }, WRONG_EXTENSION],
        [
            "another group in the extension",
            { extensions: [extension([`${APP}.dev.push`])] },
            WRONG_EXTENSION,
        ],
        ["another group in the config", { pushKeyGroup: `${APP}.dev.push` }, WRONG_GROUPS],
        // Old App IDs can have a prefix of their own, which `AppIdentifierPrefix` then holds.
        [
            "a prefix that isn't the team",
            { pushKeyGroup: `OTHER12345.com.example.app.push` },
            WRONG_GROUPS,
        ],
        ["no group in the config", { pushKeyGroup: undefined }, WRONG_GROUPS],
    ];
    it.each(cases)("refuses %s", async (_name, change, message) => {
        const error: unknown = await checkPushSigning({ ...GOOD, ...change }).catch(
            (e: unknown) => e,
        );
        expect(String(error)).toContain(message);
    });
});
