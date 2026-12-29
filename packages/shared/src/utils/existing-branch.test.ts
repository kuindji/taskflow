import { expect, test } from "bun:test";
import type { GitBranch } from "../types/git";
import { branchPlaceAndAge, freeBranches, requireExistingBranches } from "./existing-branch";

function branch(name: string, overrides: Partial<GitBranch> = {}): GitBranch {
    return {
        name,
        local: "a1",
        origin: "a1",
        committedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
        toPush: 0,
        toPull: 0,
        hold: null,
        ...overrides,
    };
}

test("only free branches, searched without case", () => {
    const branches = [
        branch("main", { hold: { kind: "base" } }),
        branch("Native-app"),
        branch("sidebar"),
    ];
    expect(freeBranches(branches, "").map((b) => b.name)).toEqual(["Native-app", "sidebar"]);
    expect(freeBranches(branches, " native ").map((b) => b.name)).toEqual(["Native-app"]);
    expect(freeBranches(branches, "main")).toEqual([]);
});

test("a branch is local when there is a local copy", () => {
    expect(branchPlaceAndAge(branch("a"))).toBe("local, 2 days ago");
    expect(branchPlaceAndAge(branch("a", { local: null }))).toBe("origin, 2 days ago");
});

test("an older machine is told apart from another failure", async () => {
    const errorAfter = (text: string) =>
        requireExistingBranches(() => Promise.reject(new Error(text))).then(
            () => null,
            (error: unknown) => (error instanceof Error ? error.message : null),
        );
    await requireExistingBranches(() => Promise.resolve({}));
    for (const text of [
        "No handler for message type: git:branches",
        'Message type "git:branches" is not permitted for mobile',
    ]) {
        expect(await errorAfter(text)).toBe(
            "Update Taskflow on this machine to use an existing branch.",
        );
    }
    expect(await errorAfter("Timed out")).toBe("Timed out");
});
