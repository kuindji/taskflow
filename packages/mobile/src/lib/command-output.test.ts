import { describe, expect, test } from "bun:test";
import { outputActions } from "./command-output";

describe("outputActions", () => {
    test("a finished 201-line result expands locally only", () => {
        expect(outputActions({ status: "completed" }, 201, 200)).toEqual({
            expandLocal: true,
            fetchFull: false,
            note: null,
        });
    });
    test("a running, wire-truncated command shows the note and does not fetch", () => {
        expect(outputActions({ status: "running", outputTruncated: true }, 10, 200)).toEqual({
            expandLocal: false,
            fetchFull: false,
            note: "Full output once the command finishes",
        });
    });
    test("the same command finished can load the full output", () => {
        expect(outputActions({ status: "completed", outputTruncated: true }, 10, 200)).toEqual({
            expandLocal: false,
            fetchFull: true,
            note: null,
        });
        expect(outputActions({ status: "failed", outputTruncated: true }, 10, 200).fetchFull).toBe(
            true,
        );
    });
    test("short complete output offers nothing", () => {
        expect(outputActions({ status: "completed" }, 3, 200)).toEqual({
            expandLocal: false,
            fetchFull: false,
            note: null,
        });
    });
});
