import { expect, test } from "bun:test";
import { relaunchArgs, UPDATE_INSTALL_FAILED_ARG } from "./relaunch-args";

test("keeps the arguments the app was started with", () => {
    expect(relaunchArgs(["/electron", ".", "--foo"], false)).toEqual([".", "--foo"]);
});

test("tells the next start about a failed install, and only that one", () => {
    const next = relaunchArgs(["/electron", "."], true);
    expect(next).toEqual([".", UPDATE_INSTALL_FAILED_ARG]);
    expect(relaunchArgs(["/electron", ...next], true)).toEqual(next);
    expect(relaunchArgs(["/electron", ...next], false)).toEqual(["."]);
});
