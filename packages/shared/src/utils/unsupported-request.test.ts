import { expect, test } from "bun:test";
import { isUnsupportedRequest } from "./unsupported-request";

test("knows both answers of an older machine, for this request only", () => {
    const answers = [
        "No handler for message type: master:sessions-list",
        'Message type "master:sessions-list" is not permitted for mobile',
        "No handler for message type: task:list",
        "Mobile session has been revoked",
    ];
    expect(
        answers.map((text) => isUnsupportedRequest(new Error(text), "master:sessions-list")),
    ).toEqual([true, true, false, false]);
    expect(isUnsupportedRequest(answers[0], "master:sessions-list")).toBe(false);
});
