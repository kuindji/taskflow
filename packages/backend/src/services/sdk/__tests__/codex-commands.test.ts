import { describe, expect, test } from "bun:test";
import { routeCodexPrompt, type CodexSkill } from "../codex-commands";

const UNSLOP: CodexSkill = { name: "unslop", path: "/skills/unslop/SKILL.md", description: "" };
const RUN: CodexSkill = { name: "run", path: "/skills/run/SKILL.md", description: "" };

function route(text: string, opts: { images?: boolean; skills?: CodexSkill[] | null } = {}) {
    const skills = opts.skills === undefined ? [UNSLOP, RUN] : opts.skills;
    return routeCodexPrompt(text, opts.images ?? false, skills);
}

describe("routeCodexPrompt", () => {
    test("ordinary text and paths start a turn", () => {
        for (const text of ["hello", "", "/", "/Users/me/x", "/tmp is full", "see /compact"]) {
            expect(route(text)).toEqual({ kind: "turn" });
        }
        for (const text of ["hello", "", "/", "/Users/me/x"]) {
            expect(route(text, { skills: null })).toEqual({ kind: "turn" });
        }
    });

    test("/compact takes neither instructions nor images", () => {
        expect(route("/compact")).toEqual({ kind: "compact" });
        expect(route(" /compact \n")).toEqual({ kind: "compact" });
        expect(route("/compact keep the plan")).toEqual({
            kind: "refused",
            message: "Codex takes no instructions with /compact",
        });
        expect(route("/compact", { images: true })).toEqual({
            kind: "refused",
            message: "/compact can't take images",
        });
    });

    test("/review takes instructions but no images", () => {
        expect(route("/review")).toEqual({ kind: "review", instructions: null });
        expect(route("/review focus on auth")).toEqual({
            kind: "review",
            instructions: "focus on auth",
        });
        expect(route("/review", { images: true })).toEqual({
            kind: "refused",
            message: "/review can't take images",
        });
    });

    test("a skill takes the rest of the text, also when it is named like a root directory", () => {
        expect(route("/unslop fix this")).toEqual({
            kind: "skill",
            skill: UNSLOP,
            args: "fix this",
        });
        expect(route("/unslop", { images: true })).toEqual({
            kind: "skill",
            skill: UNSLOP,
            args: "",
        });
        expect(route("/run the tests")).toEqual({ kind: "skill", skill: RUN, args: "the tests" });
    });

    test("an unknown name is refused, or needs the skill list when that isn't loaded", () => {
        expect(route("/nope")).toEqual({
            kind: "refused",
            message: "Codex has no /nope command in SDK chat.",
        });
        expect(route("/nope", { skills: null })).toEqual({ kind: "skills-needed" });
        // Path-led prose, unless a skill has that name.
        expect(route("/run the tests", { skills: null })).toEqual({ kind: "skills-needed" });
        expect(route("/compact", { skills: null })).toEqual({ kind: "compact" });
        expect(route("/review", { skills: null })).toEqual({ kind: "review", instructions: null });
    });
});
