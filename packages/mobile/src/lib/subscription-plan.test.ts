import { describe, expect, test } from "bun:test";
import { sessionHold } from "./subscription-plan";

describe("sessionHold", () => {
    test("chat and starting hold a live subscription", () => {
        expect(sessionHold("chat")).toEqual({ kind: "live" });
        expect(sessionHold("starting")).toEqual({ kind: "live" });
    });
    test("transcript loads a transcript", () => {
        expect(sessionHold("transcript")).toEqual({ kind: "transcript" });
    });
    test("terminals and gone hold nothing", () => {
        expect(sessionHold("terminal")).toEqual({ kind: "none" });
        expect(sessionHold("saved-terminal")).toEqual({ kind: "none" });
        expect(sessionHold("gone")).toEqual({ kind: "none" });
    });
});
