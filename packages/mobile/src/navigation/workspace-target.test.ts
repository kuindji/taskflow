import { afterEach, expect, test } from "bun:test";

import { showsProjects, workspaceTarget, type WorkspaceTarget } from "./workspace-target";

afterEach(() => workspaceTarget.clear());

test("a listener hears what was posted, so a restore needn't bring Projects up", () => {
    const heard: (boolean | undefined)[] = [];
    const stop = workspaceTarget.subscribe((target) => heard.push(target.restored));
    const target: WorkspaceTarget = {
        workspaceId: "t1",
        sessionId: "a",
        requestId: null,
        reveal: false,
    };
    workspaceTarget.post(target);
    workspaceTarget.post({ ...target, restored: true });
    stop();
    workspaceTarget.post(target);
    expect(heard).toEqual([undefined, true]);
});

test("only an alert's target brings Projects up", () => {
    const target: WorkspaceTarget = {
        workspaceId: "t1",
        sessionId: "a",
        requestId: null,
        reveal: true,
    };
    expect(showsProjects(target)).toBe(true);
    expect(showsProjects({ ...target, restored: true })).toBe(false);
    expect(showsProjects({ ...target, keepTab: true })).toBe(false);
});
