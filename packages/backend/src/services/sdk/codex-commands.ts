import { isDeepStrictEqual } from "util";
import type { SdkCommand } from "@taskflow/shared";
import { parseSlashCommand, toSdkCommand } from "./sdk-commands";

export interface CodexSkill {
    name: string;
    path: string;
    description: string;
}

/** What Taskflow runs for Codex through its own requests; a skill of the same name is hidden. */
const CODEX_COMMANDS: readonly SdkCommand[] = [
    toSdkCommand({
        name: "compact",
        description: "Summarize the conversation to free up context",
        kind: "command",
    }),
    toSdkCommand({
        name: "review",
        description: "Review uncommitted changes",
        argumentHint: "[instructions]",
        kind: "command",
    }),
];

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function firstText(...values: unknown[]): string {
    return values.find((v): v is string => typeof v === "string" && v.trim().length > 0) ?? "";
}

/** The enabled skills of a `skills/list` reply that can be typed as `/name`; first of each name wins. */
export function parseCodexSkills(result: unknown): CodexSkill[] {
    if (!isRecord(result) || !Array.isArray(result.data)) {
        throw new Error("Codex returned an unreadable skill list");
    }
    const skills = new Map<string, CodexSkill>();
    for (const entry of result.data) {
        if (!isRecord(entry) || !Array.isArray(entry.skills)) continue;
        for (const raw of entry.skills) {
            if (!isRecord(raw) || raw.enabled !== true) continue;
            const { name, path } = raw;
            if (typeof name !== "string" || typeof path !== "string" || skills.has(name)) continue;
            if (parseSlashCommand(`/${name}`)?.name !== name) continue;
            const shortDescription = isRecord(raw.interface)
                ? raw.interface.shortDescription
                : undefined;
            skills.set(name, {
                name,
                path,
                description: firstText(shortDescription, raw.shortDescription, raw.description),
            });
        }
    }
    return [...skills.values()];
}

export function buildCodexCommands(skills: readonly CodexSkill[]): SdkCommand[] {
    const taken = new Set(CODEX_COMMANDS.map((command) => command.name));
    return [
        ...CODEX_COMMANDS,
        ...skills
            .filter((skill) => !taken.has(skill.name))
            .map(({ name, description }) => toSdkCommand({ name, description, kind: "skill" })),
    ];
}

export type CodexRoute =
    | { kind: "turn" }
    | { kind: "compact" }
    | { kind: "review"; instructions: string | null }
    | { kind: "skill"; skill: CodexSkill; args: string }
    | { kind: "refused"; message: string };

/**
 * `skills: null` = list not loaded; an unknown name is then `skills-needed`, and so is prose led by
 * a root directory (`/run the tests`), since a skill may have that name.
 */
export function routeCodexPrompt(
    text: string,
    hasImages: boolean,
    skills: readonly CodexSkill[] | null,
): CodexRoute | { kind: "skills-needed" } {
    const findSkill = (name: string) => skills?.find((skill) => skill.name === name);
    const command = parseSlashCommand(
        text,
        (name) => skills === null || findSkill(name) !== undefined,
    );
    if (!command) return { kind: "turn" };
    const { name, args } = command;
    if (name === "compact" || name === "review") {
        if (name === "compact" && args) {
            return { kind: "refused", message: "Codex takes no instructions with /compact" };
        }
        if (hasImages) return { kind: "refused", message: `/${name} can't take images` };
        return name === "compact" ? { kind: name } : { kind: name, instructions: args || null };
    }
    const skill = findSkill(name);
    if (skill) return { kind: "skill", skill, args };
    if (skills === null) return { kind: "skills-needed" };
    return { kind: "refused", message: `Codex has no /${name} command in SDK chat.` };
}

/** The parts of a thread's settings that decide what a turn may touch, as Codex names them. */
export interface CodexThreadAccess {
    approvalPolicy?: unknown;
    approvalsReviewer?: unknown;
    sandboxPolicy?: unknown;
}

/** What Codex assumes for a field a sandbox policy leaves out. */
const SANDBOX_POLICY_DEFAULTS: Record<string, Record<string, unknown>> = {
    readOnly: { networkAccess: false },
    workspaceWrite: {
        writableRoots: [],
        networkAccess: false,
        excludeSlashTmp: false,
        excludeTmpdirEnvVar: false,
    },
    externalSandbox: { networkAccess: "restricted" },
};

function completeSandboxPolicy(policy: unknown): unknown {
    if (!isRecord(policy) || typeof policy.type !== "string") return policy;
    return { ...SANDBOX_POLICY_DEFAULTS[policy.type], ...policy };
}

/** Whether Codex reports exactly the access asked for; what wasn't asked for isn't compared. */
export function codexAccessMatches(asked: CodexThreadAccess, reported: CodexThreadAccess): boolean {
    return (
        (asked.approvalPolicy === undefined || asked.approvalPolicy === reported.approvalPolicy) &&
        (asked.approvalsReviewer === undefined ||
            asked.approvalsReviewer === reported.approvalsReviewer) &&
        (asked.sandboxPolicy === undefined ||
            isDeepStrictEqual(
                completeSandboxPolicy(asked.sandboxPolicy),
                completeSandboxPolicy(reported.sandboxPolicy),
            ))
    );
}
