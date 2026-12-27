import { describe, expect, test } from "bun:test";

import { parsePushData } from "./push-data";

const REQUEST = { device: "pairing-1", sessionId: "s1", requestId: "r1" };

const inTrigger = (taskflow: unknown) => ({
    request: { trigger: { type: "push", payload: { aps: {}, taskflow } }, content: { data: null } },
});

describe("parsePushData", () => {
    test("reads our object from the raw payload", () => {
        expect(parsePushData(inTrigger(REQUEST))).toEqual(REQUEST);
    });

    test("a test notification has only the pairing", () => {
        expect(parsePushData(inTrigger({ device: "pairing-1" }))).toEqual({ device: "pairing-1" });
    });

    test("reads our own notification, which has no payload, and prefers a push's", () => {
        const data = { device: "pairing-1", sessionId: "s1" };
        const content = { data: { taskflow: data, taskflowAnswer: REQUEST } };
        expect(parsePushData({ request: { trigger: null, content } })).toEqual(data);
        const pushed = inTrigger(REQUEST);
        expect(parsePushData({ request: { ...pushed.request, content } })).toEqual(REQUEST);
    });

    test("reads an outcome and leaves out what it doesn't know", () => {
        const data = { device: "pairing-1", sessionId: "s1", outcome: "o1" };
        expect(parsePushData(inTrigger({ ...data, extra: 1 }))).toEqual(data);
    });

    test.each([
        ["no notification", null],
        ["no request", {}],
        ["nothing of ours", inTrigger(undefined)],
        ["not an object", inTrigger("s1")],
        ["no pairing", inTrigger({ sessionId: "s1" })],
        ["a pairing of the wrong type", inTrigger({ ...REQUEST, device: 1 })],
        ["an empty pairing", inTrigger({ ...REQUEST, device: "" })],
        ["a chat of the wrong type", inTrigger({ ...REQUEST, sessionId: 1 })],
        ["a request of the wrong type", inTrigger({ ...REQUEST, requestId: {} })],
        ["an outcome of the wrong type", inTrigger({ ...REQUEST, outcome: 5 })],
    ])("%s gives null", (_name, notification) => {
        expect(parsePushData(notification)).toBeNull();
    });
});
