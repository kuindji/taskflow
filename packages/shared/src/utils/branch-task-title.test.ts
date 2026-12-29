import { expect, test } from "bun:test";
import { branchTaskTitle } from "./branch-task-title";

test("only a leading task/ is left out", () => {
    expect(branchTaskTitle("task/fix-login")).toBe("fix-login");
    expect(branchTaskTitle("feature/task/x")).toBe("feature/task/x");
    expect(branchTaskTitle("main")).toBe("main");
});
