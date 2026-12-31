import { describe, expect, test } from "bun:test";
import { createDecipheriv } from "node:crypto";
import type { PushEnvelope } from "@taskflow/shared/push-relay";
import fixture from "../../../shared/src/push-relay/fixtures/envelope.json";
import { pushGroup, sealPush, type PushContents } from "../../src/services/push/push-envelope";

const KEY = fixture.key;
const SESSION = "0b9a1f7e-5c1d-4a57-9a53-2f8f1f6f4a11";

function contents(text: string): PushContents {
    return {
        text,
        answerable: false,
        thread: SESSION,
        data: {
            device: "exampleDevice000",
            sessionId: SESSION,
            requestId: "5a0c7d52-93c4-4f0e-8f1b-6c1f0a8f7b33",
        },
    };
}

/** What the phone does. Throws when anything was changed. */
function openBytes({ n, c }: PushEnvelope): Buffer {
    const sealed = Buffer.from(c, "base64url");
    const decipher = createDecipheriv(
        "aes-256-gcm",
        Buffer.from(KEY.secret, "base64url"),
        Buffer.from(n, "base64url"),
    );
    decipher.setAAD(Buffer.from("taskflow-push-v1"));
    decipher.setAuthTag(sealed.subarray(-16));
    return Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]);
}

const open = (envelope: PushEnvelope) =>
    JSON.parse(openBytes(envelope).toString()) as PushContents & { pad: string };

describe("sealPush", () => {
    test("gives the envelope that the phone's code is checked against", () => {
        const nonce = Buffer.from(fixture.nonce, "base64url");
        expect(sealPush(KEY, fixture.contents, nonce)).toEqual(fixture.envelope as PushEnvelope);
    });

    test("can be opened with the key, and holds nothing but the contents and padding", () => {
        const envelope = sealPush(KEY, contents("Hello"));
        expect(envelope).toMatchObject({ v: 1, k: KEY.id });
        const { pad, ...rest } = open(envelope);
        expect(rest).toEqual(contents("Hello"));
        expect(pad).toMatch(/^ *$/);
    });

    test("never uses a nonce twice", () => {
        const [one, two] = [sealPush(KEY, contents("a")), sealPush(KEY, contents("a"))];
        expect(one.n).toHaveLength(16);
        expect(one.n).not.toBe(two.n);
        expect(one.c).not.toBe(two.c);
    });

    test("has the same length for a short and a long title", () => {
        const lengths = [10, 60].map((n) => openBytes(sealPush(KEY, contents("x".repeat(n)))));
        expect(lengths.map((bytes) => bytes.length)).toEqual([512, 512]);
        expect(openBytes(sealPush(KEY, contents("x".repeat(400)))).length % 256).toBe(0);
    });

    const FAMILY = "👩‍👩‍👧‍👦";
    test.each<[string, string, string]>([
        ["5000 letters", "x".repeat(5000), "x"],
        ["500 family emoji", FAMILY.repeat(500), FAMILY],
        ["2000 quotes, which take two bytes each", '"'.repeat(2000), '"'],
    ])("cuts %s between characters", (_name, text, character) => {
        const envelope = sealPush(KEY, contents(text));
        const bytes = openBytes(envelope);
        expect(bytes.length).toBe(1792);
        const opened = open(envelope);
        const kept = opened.text.slice(0, -1);
        expect(opened.text.endsWith("…")).toBe(true);
        expect(kept.length).toBeGreaterThan(600);
        expect(kept).toBe(character.repeat(kept.length / character.length));
        expect(opened.data).toEqual(contents("").data);
        expect(opened.thread).toBe(SESSION);
    });

    test("cuts nothing off a text that just fits", () => {
        const room = 1792 - Buffer.byteLength(JSON.stringify({ ...contents(""), pad: "" }));
        const fitting = "x".repeat(room);
        expect(open(sealPush(KEY, contents(fitting))).text).toBe(fitting);
        expect(open(sealPush(KEY, contents(`${fitting}x`))).text).toBe(`${"x".repeat(room - 3)}…`);
    });

    test("replaces half an emoji, which Swift's decoder refuses", () => {
        expect(open(sealPush(KEY, contents("a\ud83d"))).text).toBe("a\ufffd");
    });

    test("stays within Apple's 4096 bytes in the body the relay builds", () => {
        const { v, k, n, c } = sealPush(KEY, contents("x".repeat(5000)));
        const body = JSON.stringify({
            aps: {
                alert: { body: "An agent needs you. Open Taskflow." },
                sound: "default",
                "mutable-content": 1,
                "thread-id": "a".repeat(32),
            },
            sealed: { v, k, n, c },
        });
        expect(Buffer.byteLength(body)).toBeLessThan(4096);
        // The relay's own limit for this part.
        expect(c.length).toBeLessThanOrEqual(2600);
    });

    test("refuses IDs that leave no room", () => {
        const huge = { ...contents("Hello"), thread: "x".repeat(2000) };
        expect(() => sealPush(KEY, huge)).toThrow("too long");
    });
});

describe("pushGroup", () => {
    test("is the same for one chat and tells nothing about it", () => {
        const group = pushGroup("group-key", SESSION);
        expect(group).toMatch(/^[0-9a-f]{32}$/);
        expect(pushGroup("group-key", SESSION)).toBe(group);
        expect(pushGroup("group-key", "another")).not.toBe(group);
        expect(pushGroup("another key", SESSION)).not.toBe(group);
    });
});
