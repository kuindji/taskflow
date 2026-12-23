import { describe, expect, test } from "bun:test";
import type { ActionDefinition } from "@taskflow/shared";

import { actionLaunch, mayHaveActions, workspaceActions } from "./workspace-actions";

function action(id: string, patch: Partial<ActionDefinition> = {}): ActionDefinition {
    return {
        id,
        name: id,
        prompt: `Do ${id}`,
        sessionType: "claude",
        standalone: true,
        createdAt: "2026-12-16T00:00:00Z",
        updatedAt: "2026-12-16T00:00:00Z",
        ...patch,
    };
}
const ids = (actions: { id: string }[]) => actions.map((a) => a.id);

describe("workspaceActions", () => {
    test("lists the global actions and this project's, by name", () => {
        const actions = [
            action("test"),
            action("build", { projectId: "p1" }),
            action("other", { projectId: "p2" }),
            action("flow-only", { standalone: false }),
            action("unmarked", { standalone: undefined }),
        ];
        expect(ids(workspaceActions(actions, "p1", ["claude"]))).toEqual(["build", "test"]);
        // Master is in no project.
        expect(ids(workspaceActions(actions, null, ["claude"]))).toEqual(["test"]);
    });

    test("leaves out what can't run as a chat on this machine", () => {
        const actions = [
            action("shell", { sessionType: "shell" }),
            action("pi", { sessionType: "pi" }),
            action("codex", { sessionType: "codex" }),
            action("terminal", { sessionMode: "cli" }),
        ];
        expect(ids(workspaceActions(actions, "p1", ["claude"]))).toEqual(["terminal"]);
    });
});

describe("actionLaunch", () => {
    test("sends the action's name, prompt and options", () => {
        const agentOptions = { type: "claude", model: "opus" } as const;
        const [review] = workspaceActions([action("review", { agentOptions })], "p1", ["claude"]);
        expect(actionLaunch(review)).toEqual({
            agentType: "claude",
            agentOptions,
            label: "review",
            prompt: "Do review",
        });
    });

    test("turns Antigravity's remote control off, which a chat refuses", () => {
        const [saved, plain] = workspaceActions(
            [
                action("a", {
                    sessionType: "antigravity",
                    agentOptions: { type: "antigravity", sandbox: true, remoteControl: true },
                }),
                action("b", { sessionType: "antigravity" }),
            ],
            "p1",
            ["antigravity"],
        );
        expect(actionLaunch(saved).agentOptions).toEqual({
            type: "antigravity",
            sandbox: true,
            remoteControl: false,
        });
        expect(actionLaunch(plain).agentOptions).toEqual({
            type: "antigravity",
            remoteControl: false,
        });
    });
});

describe("mayHaveActions", () => {
    test("follows the list once the machine has answered", async () => {
        let count = 5;
        const answered = async () => {
            count = 0;
        };
        expect(await mayHaveActions(answered, () => count)).toBe(false);
        expect(
            await mayHaveActions(
                () => Promise.resolve(),
                () => 1,
            ),
        ).toBe(true);
    });

    test("doesn't wait for a machine that is slow to answer, and assumes there are some", async () => {
        expect(
            await mayHaveActions(
                () => new Promise(() => {}),
                () => 0,
                5,
            ),
        ).toBe(true);
    });
});
