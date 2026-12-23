import { describe, expect, it } from "bun:test";
import type { SdkSecretRequestItem, SecretRequestDetails } from "../types/secret-request";
import {
    isOpenSecretRequest,
    isRequestSecretToolName,
    parseSecretRequestDetails,
    readSecretAnswerMessage,
    readSecretValues,
    secretAnswerMessage,
    secretRequestInputs,
    secretRequestReasonParts,
} from "./secret-request";

const single: SecretRequestDetails = {
    label: "OPENAI_API_KEY",
    reason: "Needed to run the transcription test.",
};
const account: SecretRequestDetails = {
    label: "Test account",
    reason: "To sign in.",
    fields: [
        { name: "email", label: "Email", secret: false },
        { name: "password", label: "Password" },
        { name: "otp", label: "Code", placeholder: "123456", optional: true },
    ],
};

function item(overrides: Partial<SdkSecretRequestItem> = {}): SdkSecretRequestItem {
    return {
        kind: "secret_request",
        id: "req-1",
        turnId: "turn-1",
        createdAt: "2026-12-23T10:00:00.000Z",
        status: "pending",
        ...single,
        ...overrides,
    };
}

function errorOf(run: () => unknown): string {
    try {
        run();
    } catch (error) {
        if (error instanceof Error) return error.message;
        throw error;
    }
    throw new Error("Expected it to throw");
}

describe("isRequestSecretToolName", () => {
    it("recognizes the tool under every agent's prefix and no other tool", () => {
        for (const prefix of ["", "mcp__taskflow__", "taskflow/", "taskflow_", "taskflow."]) {
            expect([prefix, isRequestSecretToolName(prefix + "request_secret")]).toEqual([
                prefix,
                true,
            ]);
        }
        for (const name of ["my_request_secret", "mcp__other__request_secret", "request_secret_x"])
            expect([name, isRequestSecretToolName(name)]).toEqual([name, false]);
    });
});

describe("isOpenSecretRequest", () => {
    it("is open while the owner has something to do", () => {
        expect(isOpenSecretRequest(item())).toBe(true);
        expect(isOpenSecretRequest(item({ status: "saved", delivery: "unconfirmed" }))).toBe(true);
        expect(isOpenSecretRequest(item({ status: "declined", delivery: "unconfirmed" }))).toBe(
            true,
        );
        expect(isOpenSecretRequest(item({ status: "saved", delivery: "queued" }))).toBe(false);
        expect(isOpenSecretRequest(item({ status: "saved" }))).toBe(false);
        expect(isOpenSecretRequest(item({ status: "cancelled" }))).toBe(false);
    });
});

describe("parseSecretRequestDetails", () => {
    it("returns a full valid input unchanged", () => {
        const full: SecretRequestDetails = {
            label: "Test account",
            reason: "To sign in.\nAsk the admin for one.",
            url: "https://example.com/keys?a=1",
            placeholder: "sk-…",
            fields: [
                {
                    name: "email",
                    label: "Email",
                    placeholder: "a@b.c",
                    secret: false,
                    optional: true,
                },
                { name: "pass_2", label: "Password", secret: true, optional: false },
            ],
        };
        expect(parseSecretRequestDetails(full)).toEqual(full);
        expect(parseSecretRequestDetails(single)).toEqual(single);
    });

    it("drops what isn't part of a request and optional values sent as null", () => {
        expect(
            parseSecretRequestDetails({
                ...single,
                url: null,
                placeholder: null,
                fields: null,
                value: "x",
            }),
        ).toEqual(single);
    });

    const field = (name: string, extra: Record<string, unknown> = {}) => ({
        name,
        label: name,
        ...extra,
    });
    const nine = Array.from({ length: 9 }, (_, index) => field(`f${index}`));
    const wide = "\u20ac";
    const cases: [string, unknown, RegExp][] = [
        ["no object", "OPENAI_API_KEY", /object/],
        ["no label", { reason: "x" }, /label/],
        ["no reason", { label: "KEY" }, /reason/],
        ["a blank reason", { label: "KEY", reason: "  " }, /reason/],
        ["a long reason", { ...single, reason: "x".repeat(2001) }, /reason.*2000/],
        ["a two-line label", { ...single, label: "KEY\nmore" }, /label.*one line/],
        ["a long label", { ...single, label: "x".repeat(201) }, /label.*200/],
        ["a two-line placeholder", { ...single, placeholder: "a\nb" }, /placeholder.*one line/],
        ["a script link", { ...single, url: "javascript:alert(1)" }, /url.*http/],
        ["a file link", { ...single, url: "file:///x" }, /url.*http/],
        [
            "a long link",
            { ...single, url: "https://a.dev/".padEnd(2001, "x") },
            /url.*2000 characters/,
        ],
        ["no fields", { ...single, fields: [] }, /fields.*1 to 8/],
        ["9 fields", { ...single, fields: nine }, /fields.*1 to 8/],
        ["fields that aren't a list", { ...single, fields: { a: 1 } }, /fields.*1 to 8/],
        ["a field that isn't an object", { ...single, fields: ["a"] }, /fields\[0\]/],
        [
            "duplicate names",
            { ...single, fields: [field("a"), field("a")] },
            /twice.*"a"|"a".*twice/,
        ],
        ["a bad field name", { ...single, fields: [field("1a")] }, /fields\[0\]\.name/],
        ["a field name with a line break", { ...single, fields: [field("a\n")] }, /name/],
        [
            "a two-line field label",
            { ...single, fields: [field("a", { label: "x\ny" })] },
            /fields\[0\]\.label.*one line/,
        ],
        [
            "a flag that isn't a boolean",
            { ...single, fields: [field("a", { secret: "false" })] },
            /fields\[0\]\.secret/,
        ],
        [
            "details above 16 KB",
            {
                ...single,
                reason: wide.repeat(2000),
                url: "https://a.dev/".padEnd(2000, "x"),
                fields: Array.from({ length: 8 }, (_, index) =>
                    field(`f${index}`, {
                        label: wide.repeat(200),
                        placeholder: wide.repeat(200),
                    }),
                ),
            },
            /16 KB/,
        ],
    ];
    it.each(cases)("refuses %s", (_name, input, message) => {
        expect(errorOf(() => parseSecretRequestDetails(input))).toMatch(message);
    });
});

describe("readSecretValues", () => {
    it("removes one line break at the end and nothing else", () => {
        for (const [typed, saved] of [
            ["abc\n", "abc"],
            ["abc\r\n", "abc"],
            [" a b ", " a b "],
            ["a\tb", "a\tb"],
            ["x".repeat(4096) + "\n", "x".repeat(4096)],
        ]) {
            expect(readSecretValues(single, { value: typed })).toEqual({ value: saved });
        }
    });

    it("leaves out an optional field without a value", () => {
        for (const otp of [{ otp: "" }, { otp: "\n" }, {}]) {
            expect(readSecretValues(account, { email: "a@b.c", password: "pw", ...otp })).toEqual({
                email: "a@b.c",
                password: "pw",
            });
        }
    });

    it("works with field names that objects inherit", () => {
        const details = { ...single, fields: [{ name: "constructor", label: "C" }] };
        expect(readSecretValues(details, { constructor: "abc" })).toEqual({ constructor: "abc" });
        expect(errorOf(() => readSecretValues(details, {}))).toContain('"constructor"');
    });

    const value = "s3cr3t-value";
    const optionalOnly: SecretRequestDetails = {
        ...single,
        fields: [{ name: "a", label: "A", optional: true }],
    };
    const cases: [string, SecretRequestDetails, unknown, RegExp][] = [
        ["two lines", single, { value: `${value}\nmore` }, /"value".*one line/],
        ["two line breaks at the end", single, { value: `${value}\n\n` }, /"value".*one line/],
        ["a bare carriage return", single, { value: `${value}\r` }, /"value".*one line/],
        ["4097 characters", single, { value: value.padEnd(4097, "x") }, /"value".*4096/],
        ["a value that isn't text", single, { value: [value] }, /"value"/],
        ["an empty value", single, { value: "" }, /"value".*missing/],
        ["an empty required field", account, { email: value, password: "" }, /"password".*missing/],
        ["nothing filled in", optionalOnly, { a: "" }, /at least one/],
        ["a key it didn't ask for", single, { value, [value]: value }, /didn't ask for/],
        ["a field of another request", account, { value }, /didn't ask for/],
        ["no object", single, value, /object/],
        ["a list", single, [value], /object/],
    ];
    it.each(cases)("refuses %s without repeating the value", (_name, details, reply, message) => {
        const error = errorOf(() => readSecretValues(details, reply));
        expect(error).toMatch(message);
        expect(error).not.toContain(value);
    });
});

describe("secretRequestInputs", () => {
    it("gives a request without fields one masked, required input", () => {
        expect(secretRequestInputs(single)).toEqual([
            {
                key: "value",
                label: "OPENAI_API_KEY",
                placeholder: "Paste the secret",
                secret: true,
                optional: false,
            },
        ]);
        expect(secretRequestInputs({ ...single, placeholder: "sk-…" })[0].placeholder).toBe("sk-…");
    });

    it("gives every field an input and marks the optional ones", () => {
        expect(secretRequestInputs(account)).toEqual([
            { key: "email", label: "Email", placeholder: "", secret: false, optional: false },
            { key: "password", label: "Password", placeholder: "", secret: true, optional: false },
            {
                key: "otp",
                label: "Code (optional)",
                placeholder: "123456",
                secret: true,
                optional: true,
            },
        ]);
    });
});

describe("the message for a late answer", () => {
    const guide =
        "Read a file only inside the command that needs it. Pass the value through the environment or stdin, not as an argument, " +
        'for example OPENAI_API_KEY="$(cat <file>)" bun test. Never print it. The files are deleted 24 hours after they were saved.';

    it("names the file of a saved value", () => {
        const request = item({ status: "saved", files: { value: "/path/to/file" } });
        expect(secretAnswerMessage(request)).toBe(
            `[request_secret req-1] OPENAI_API_KEY: saved\nvalue: \`/path/to/file\`\n${guide}`,
        );
    });

    it("names one file per answered field, in the order they were asked for", () => {
        const request = item({
            ...account,
            status: "saved",
            files: { password: "/s/2", email: "/s/1" },
        });
        expect(secretAnswerMessage(request)).toBe(
            `[request_secret req-1] Test account: saved\nemail: \`/s/1\`\npassword: \`/s/2\`\n${guide}`,
        );
    });

    it("says that the owner declined", () => {
        expect(secretAnswerMessage(item({ status: "declined" }))).toBe(
            "[request_secret req-1] OPENAI_API_KEY: declined\n" +
                "Don't ask for it again, in the chat or elsewhere. Say what is blocked and go on without it.",
        );
    });

    it("exists only for an answered request", () => {
        for (const status of ["pending", "cancelled"] as const)
            expect(errorOf(() => secretAnswerMessage(item({ status })))).toContain(status);
    });

    it("is read back, whatever the label contains", () => {
        for (const label of ["OPENAI_API_KEY", "a: saved", "x: declined", "[request_secret y] z"]) {
            const saved = item({ label, status: "saved", files: { value: "/p" } });
            const declined = item({ label, status: "declined" });
            expect(readSecretAnswerMessage(secretAnswerMessage(saved))).toEqual({
                requestId: "req-1",
                label,
                answer: "saved",
            });
            expect(readSecretAnswerMessage(secretAnswerMessage(declined))).toEqual({
                requestId: "req-1",
                label,
                answer: "declined",
            });
        }
    });

    it("is read back with Windows line breaks", () => {
        const message = secretAnswerMessage(item({ status: "declined" }));
        expect(readSecretAnswerMessage(message.replaceAll("\n", "\r\n"))).toEqual({
            requestId: "req-1",
            label: "OPENAI_API_KEY",
            answer: "declined",
        });
    });

    it("isn't seen in ordinary text", () => {
        const message = secretAnswerMessage(item({ status: "declined" }));
        for (const text of ["", "hello", `Look:\n${message}`, ` ${message}`, "[request_secret] x"])
            expect(readSecretAnswerMessage(text)).toBeNull();
    });
});

// Ported from t3code (MIT): packages/client-runtime/src/secretRequest.test.ts at 38ca159 (reason links).
describe("secretRequestReasonParts", () => {
    const parts = (reason: string, url?: string) =>
        secretRequestReasonParts({ label: "KEY", reason, url });

    it("finds the one link in a reason", () => {
        for (const [reason, href] of [
            [
                "Open this link and sign in: https://a.dev/x?s=1. Then paste the code.",
                "https://a.dev/x?s=1",
            ],
            ["Open [https://a.dev/x?s=1](https://a.dev/x?s=1) and sign in.", "https://a.dev/x?s=1"],
            ["Open **https://a.dev/x?s=1** and sign in.", "https://a.dev/x?s=1"],
            ["Open https://a.dev or https://b.dev.", undefined],
            ["Open [https://a.dev](https://b.dev).", undefined],
            ["Paste the code the CLI printed.", undefined],
        ] as const) {
            expect([reason, parts(reason).link?.href]).toEqual([reason, href]);
        }
    });

    it("keeps balanced parentheses in the link and the trailing punctuation in the reason", () => {
        const url = "https://a.dev/page_(keys)";
        const after = ")".repeat(32_000) + ".";
        expect(parts("Open " + url + after, url)).toEqual({
            before: "Open ",
            link: { href: url, host: "a.dev" },
            after,
        });
    });

    it("uses the original span when the host or root path normalizes", () => {
        expect(parts("Go to https://A.dev?state=abc.")).toEqual({
            before: "Go to ",
            link: { href: "https://a.dev/?state=abc", host: "a.dev" },
            after: ".",
        });
        expect(
            parts(
                "Skip https://a.dev/keys_ and https://a.dev/keys/ for [https://a.dev/keys](https://a.dev/keys).",
                "https://a.dev/keys",
            ),
        ).toMatchObject({
            before: "Skip https://a.dev/keys_ and https://a.dev/keys/ for ",
            after: ".",
        });
    });

    it("shows a link once: in place when the reason has it, else after the reason", () => {
        expect(parts("Sign in at https://a.dev/login. Then paste it.")).toEqual({
            before: "Sign in at ",
            link: { href: "https://a.dev/login", host: "a.dev" },
            after: ". Then paste it.",
        });
        expect(parts("Open https://a.dev to sign in", "https://a.dev")).toMatchObject({
            before: "Open ",
            after: " to sign in",
        });
        expect(parts("to create checkouts ", "https://a.dev/keys")).toMatchObject({
            before: "to create checkouts ",
            link: { href: "https://a.dev/keys" },
            after: "",
        });
        expect(
            parts(
                "Not https://a.dev-old or https://a.dev.io: open https://a.dev, then paste.",
                "https://a.dev",
            ),
        ).toMatchObject({
            before: "Not https://a.dev-old or https://a.dev.io: open ",
            after: ", then paste.",
        });
        expect(parts("Did you open https://a.dev? Paste it.")).toMatchObject({
            before: "Did you open ",
            after: "? Paste it.",
        });
        expect(parts("Open [keys](https://a.dev/keys) and copy one.")).toMatchObject({
            before: "Open keys (",
            after: ") and copy one.",
        });
        expect(parts("Use https://b.dev/?next=https://a.dev", "https://a.dev")).toMatchObject({
            before: "Use https://b.dev/?next=https://a.dev ",
            after: "",
        });
        expect(parts("Paste the code.")).toEqual({
            before: "Paste the code.",
            link: null,
            after: "",
        });
    });
});
