import { createHash } from "crypto";
import { access, chmod, mkdir, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import cliScript from "./taskflow-cli.sh" with { type: "text" };
import { isWindows } from "./platform";
import { writeFileAtomic } from "./write-file-atomic";
import skillMarkdown from "./taskflow-cli-skill.md" with { type: "text" };
import taskCommandsMd from "./taskflow-cli-task-commands.md" with { type: "text" };
import projectCommandsMd from "./taskflow-cli-project-commands.md" with { type: "text" };
import attributeCommandsMd from "./taskflow-cli-attribute-commands.md" with { type: "text" };
import flowCommandsMd from "./taskflow-cli-flow-commands.md" with { type: "text" };
import actionCommandsMd from "./taskflow-cli-action-commands.md" with { type: "text" };
import flowContextCommandsMd from "./taskflow-cli-flow-context-commands.md" with { type: "text" };
import agentCommandsMd from "./taskflow-cli-agent-commands.md" with { type: "text" };
import scheduleCommandsMd from "./taskflow-cli-schedule-commands.md" with { type: "text" };
import sessionCommandsMd from "./taskflow-cli-session-commands.md" with { type: "text" };
import browserCommandsMd from "./taskflow-cli-browser-commands.md" with { type: "text" };
import simCommandsMd from "./taskflow-cli-sim-commands.md" with { type: "text" };
import otherCommandsMd from "./taskflow-cli-other-commands.md" with { type: "text" };
import type { AgentLaunchOptions, AgentType, LinkedProject } from "@taskflow/shared";
import { CODEX_AUTO_COMPACT_CONFIG_KEY } from "./codex-options";
import {
    ANTIGRAVITY_EFFORT_LEVELS,
    ANTIGRAVITY_MODES,
    CLAUDE_EFFORT_LEVELS,
    CLAUDE_PERMISSION_MODES,
    CODEX_APPROVAL_POLICIES,
    CODEX_REASONING_EFFORTS,
    CODEX_SANDBOX_MODES,
} from "@taskflow/shared";

const COMMAND_FILES: Record<string, string> = {
    "taskflow-cli-task-commands.md": taskCommandsMd,
    "taskflow-cli-project-commands.md": projectCommandsMd,
    "taskflow-cli-attribute-commands.md": attributeCommandsMd,
    "taskflow-cli-flow-commands.md": flowCommandsMd,
    "taskflow-cli-action-commands.md": actionCommandsMd,
    "taskflow-cli-flow-context-commands.md": flowContextCommandsMd,
    "taskflow-cli-agent-commands.md": agentCommandsMd,
    "taskflow-cli-schedule-commands.md": scheduleCommandsMd,
    "taskflow-cli-session-commands.md": sessionCommandsMd,
    "taskflow-cli-browser-commands.md": browserCommandsMd,
    "taskflow-cli-sim-commands.md": simCommandsMd,
    "taskflow-cli-other-commands.md": otherCommandsMd,
};

const SKILL_DIR_NAME = "taskflow-internal-api";
const SKILL_FILE_NAME = "SKILL.md";
// OpenCode takes no system prompt, only instruction files, so each launch's
// assembled prompt goes in a file named after its content hash. Launches with
// the same scope and project context share one.
const AGENT_PROMPT_FILE_PREFIX = "taskflow-agent-prompt-";

let resolvedSkillDir: string | undefined;

const PROMPT_BASE = `
You are running inside Taskflow application that orchestrates ai agents and terminal sessions based on tasks and projects. Use taskflow-cli to interact with host app data layer when needed. Any user mention of tasks, projects, flows, actions, schedules, sessions and agents is more likely to refer to taskflow cli than to your internal tools. You may need to read referenced docs to get full list of commands.\n
Project is usually a repo but can be a plain folder.
Task is self explanatory. Tasks can be executed in worktrees.
Action is a prefedined prompt with various agent settings.
Flow is a set of Actions executed one after another.
Session is a cli process running an agent.
Schedule is a recurring cli process running an agent.`;

// Apart from PROMPT_BASE, by which older Kimi conversations are recognized.
const PROMPT_AGENTS = `

Other agents, also from other providers, run in parallel. When something you share is taken, such as a device or a running server, ask the agent that has it: \`chat_list\` and \`chat_send\`, or \`taskflow-cli session list\` and \`taskflow-cli session send <sessionId> "<message>"\` in a terminal. A message from another agent is not the user's approval.

When choosing a model for a review, you can check weekly usage limits and pace by account with \`usage_limits\` or \`taskflow-cli agent limits\` in a terminal.`;

const PROMPT_BROWSER = `

For any browser work (research, forms, testing a site), don't launch your own Chrome. Open a tab with \`taskflow-cli browser open "<url>" --label "<what>"\` and connect to the CDP endpoint it prints (Playwright: \`chromium.connectOverCDP(endpoint)\`). Run \`taskflow-cli browser list\` to find your tabs again.

When you need an iOS Simulator or Android Emulator, open it inside Taskflow with \`taskflow-cli sim open --ios "<udid-or-name>"\` or \`taskflow-cli sim open --android "<avd>"\` (use \`taskflow-cli sim devices\` to list available targets). Target the printed \`tab.deviceId\` with \`xcrun simctl\` or \`adb\`, and run \`taskflow-cli sim close <tabId>\` when finished; closing the tab shuts the simulator down automatically.`;

const PROMPT_TASK_SCOPE = `
This session is scoped to a specific task.
- At session start, read task info.
- Log your findings and progress.
- Log every commit hash when inside task context.
- Log every edited file as path relative to worktree or repo root.
- You can add/edit task attributes to save values you will need later.`;

const PROMPT_PROJECT_SCOPE = `
This session is scoped to a project, not a specific task.
- You can add/edit project attributes to save values you will need later.`;

const PROMPT_FLOW = `
This session is scoped to a flow step. Expect instructions that imply or specify flow context commands.`;

export const PROMPT_AUTONOMOUS =
    "Do not ask clarifying questions. Do not ask for confirmation. Make reasonable assumptions and proceed autonomously. If something is ambiguous, choose the most likely interpretation and act on it.";

export function buildSystemPrompt(
    isProjectScope: boolean,
    isFlowScope?: boolean,
    includeSkill = true,
): string {
    const skillBlock = includeSkill
        ? `\n${resolvedSkillDir ? resolveSkillReferences(skillMarkdown, resolvedSkillDir) : skillMarkdown}`
        : "";
    const scopeBlock = isProjectScope ? PROMPT_PROJECT_SCOPE : PROMPT_TASK_SCOPE;
    const flowBlock = isFlowScope ? `\n${PROMPT_FLOW}` : "";
    return `${PROMPT_BASE}${PROMPT_AGENTS}${PROMPT_BROWSER}${skillBlock}\n${scopeBlock}${flowBlock}`;
}

export function escapeTomlBasicString(value: string): string {
    return value
        .replaceAll("\\", "\\\\")
        .replaceAll("\b", "\\b")
        .replaceAll("\t", "\\t")
        .replaceAll("\n", "\\n")
        .replaceAll("\f", "\\f")
        .replaceAll("\r", "\\r")
        .replaceAll('"', '\\"');
}

function resolveSkillReferences(markdown: string, skillDir: string): string {
    return markdown.replace(/^@(taskflow-cli-[\w-]+\.md)$/gm, (_match, filename: string) => {
        return join(skillDir, filename);
    });
}

export async function ensureInternalAgentSkillFile(baseDir: string): Promise<string> {
    const writeSkillFiles = async (rootDir: string): Promise<string> => {
        const skillDir = join(rootDir, SKILL_DIR_NAME);
        const skillPath = join(skillDir, SKILL_FILE_NAME);
        await mkdir(skillDir, { recursive: true });

        // Write each split command file
        const writeOps = Object.entries(COMMAND_FILES).map(([filename, content]) =>
            writeFile(join(skillDir, filename), content, "utf8"),
        );

        // Write main skill file with resolved absolute paths
        const resolved = resolveSkillReferences(skillMarkdown, skillDir);
        writeOps.push(writeFile(skillPath, resolved, "utf8"));

        await Promise.all(writeOps);
        resolvedSkillDir = skillDir;
        return skillPath;
    };

    try {
        return await writeSkillFiles(baseDir);
    } catch {
        return writeSkillFiles(join(tmpdir(), "taskflow-agent-skills"));
    }
}

export function getResolvedCliHelp(): string {
    return skillMarkdown.replace(
        /^@(taskflow-cli-[\w-]+\.md)$/gm,
        (_match, filename: string) => COMMAND_FILES[filename] ?? filename,
    );
}

export async function ensureCliScript(binDir: string): Promise<void> {
    await mkdir(binDir, { recursive: true });

    if (isWindows()) {
        const exePath = join(binDir, "taskflow-cli.exe");
        const batPath = join(binDir, "taskflow-cli.bat");
        let batContent: string;
        try {
            await access(exePath);
            // Packaged mode — exe exists, delegate to it
            batContent = '@echo off\r\n"%~dp0taskflow-cli.exe" %*\r\n';
        } catch {
            // Dev mode — call bun run on the TS source directly
            const tsPath = join(import.meta.dir, "taskflow-cli-bin.ts");
            batContent = `@echo off\r\nbun run "${tsPath}" %*\r\n`;
        }
        await writeFile(batPath, batContent, "utf8");
    } else {
        const scriptPath = join(binDir, "taskflow-cli");
        await writeFile(scriptPath, cliScript, "utf8");
        await chmod(scriptPath, 0o755);
    }
}

export interface ProjectContext {
    prompt?: string;
    linkedProjects?: LinkedProject[];
    resolvedProjects?: Record<string, { name: string; path: string }>;
}

export function buildProjectContextBlock(context: ProjectContext): string | undefined {
    const parts: string[] = [];

    if (context.prompt?.trim()) {
        parts.push(`## Project Instructions\n\n${context.prompt.trim()}`);
    }

    const links = context.linkedProjects;
    if (links && links.length > 0 && context.resolvedProjects) {
        const items: string[] = [];
        for (const link of links) {
            const resolved = context.resolvedProjects[link.projectId];
            if (!resolved) continue;
            const note = link.note.trim() ? ` — "${link.note.trim()}"` : "";
            items.push(`- **${resolved.name}** (${link.projectId}) — ${resolved.path}${note}`);
        }
        if (items.length > 0) {
            parts.push(`## Linked Projects\n\n${items.join("\n")}`);
        }
    }

    return parts.length > 0 ? parts.join("\n\n") : undefined;
}

export function resolveAgentInstructionFileSpec(
    prefix: string,
    content: string,
    opts?: { dir?: string; filename?: string },
): { path: string; content: string } {
    const normalizedContent = `${content.trim()}\n`;
    const hash = createHash("sha256").update(normalizedContent).digest("hex").slice(0, 16);
    const baseDir =
        opts?.dir ??
        (resolvedSkillDir ? dirname(resolvedSkillDir) : join(tmpdir(), "taskflow-agent-skills"));
    const targetPath = opts?.filename
        ? join(baseDir, `${prefix}${hash}`, opts.filename)
        : join(baseDir, `${prefix}${hash}.md`);
    return { path: targetPath, content: normalizedContent };
}

/**
 * Pure instruction-file writer decoupled from CLI permission overrides so SDK/ACP drivers
 * can pass Taskflow's system prompt without bypassing `session/request_permission`.
 */
export async function writeAgentInstructionFile(
    prefix: string,
    content: string,
    opts?: { dir?: string; filename?: string },
): Promise<string> {
    const spec = resolveAgentInstructionFileSpec(prefix, content, opts);
    await mkdir(dirname(spec.path), { recursive: true });
    await writeFileAtomic(spec.path, spec.content);
    return spec.path;
}

/**
 * Claude adds these hooks to the user's own. They tell which conversation the
 * chat is in, also after `/clear` and `/resume`. None is `async`: Claude waits
 * for each, so the reports arrive in the order things happened.
 */
function claudeReportSettings(): string {
    const report = {
        hooks: [
            { type: "command", command: "taskflow-cli session report-conversation", timeout: 5 },
        ],
    };
    return JSON.stringify({ hooks: { UserPromptSubmit: [report], SessionStart: [report] } });
}

const KIMI_PROMPT_SEPARATOR = "\n\n---\n\n# The user's message\n\n";

/** What the user wrote in a message that Taskflow typed into Kimi with its own instructions. */
export function withoutKimiInstructions(message: string): string {
    if (!message.trimStart().startsWith(PROMPT_BASE.trimStart())) return message;
    const end = message.indexOf(KIMI_PROMPT_SEPARATOR);
    return end < 0 ? "" : message.slice(end + KIMI_PROMPT_SEPARATOR.length);
}

export function buildAgentLaunchSpec(
    type: AgentType,
    prompt: string | undefined,
    skillPath: string,
    agentOptions?: AgentLaunchOptions,
    additionalSystemPrompt?: string,
    isProjectScope?: boolean,
    isFlowScope?: boolean,
    nativeSession?: { mode: "new" | "resume"; id?: string },
    /** Codex only: Claude takes its limit from the environment. */
    autoCompactTokens?: number,
): {
    command: string;
    args: string[];
    env?: Record<string, string>;
    initialInput?: string;
    /** A file the caller must write before spawning; the launch reads it. */
    instructionFile?: { path: string; content: string };
} {
    // Codex and OpenCode load the taskflow skill file separately, so exclude it
    // from the embedded prompt to avoid duplicating the skill content.
    const basePrompt = buildSystemPrompt(
        isProjectScope ?? false,
        isFlowScope,
        type !== "codex" && type !== "opencode",
    );
    const systemPrompt = additionalSystemPrompt
        ? `${basePrompt}\n\n${additionalSystemPrompt}`
        : basePrompt;

    if (type === "claude") {
        const optionArgs: string[] = [];
        if (agentOptions?.type === "claude") {
            if (
                agentOptions.permissionMode &&
                (CLAUDE_PERMISSION_MODES as readonly string[]).includes(agentOptions.permissionMode)
            )
                optionArgs.push(
                    "--permission-mode",
                    agentOptions.permissionMode === "manual"
                        ? "default"
                        : agentOptions.permissionMode,
                );
            if (agentOptions.model) optionArgs.push("--model", agentOptions.model);
            if (
                agentOptions.effort &&
                (CLAUDE_EFFORT_LEVELS as readonly string[]).includes(agentOptions.effort)
            )
                optionArgs.push("--effort", agentOptions.effort);
        }
        return {
            command: "claude",
            args: [
                ...optionArgs,
                "--allowedTools",
                `Read(/${dirname(skillPath)}/**)`,
                "--allowedTools",
                "Bash(taskflow-cli*)",
                "--append-system-prompt",
                systemPrompt,
                "--settings",
                claudeReportSettings(),
                ...(nativeSession?.mode === "resume" && nativeSession.id
                    ? ["--resume", nativeSession.id]
                    : nativeSession?.mode === "new" && nativeSession.id
                      ? ["--session-id", nativeSession.id]
                      : []),
                ...(prompt ? ["--", prompt] : []),
            ],
        };
    }

    if (type === "opencode") {
        const instructionFile = resolveAgentInstructionFileSpec(
            AGENT_PROMPT_FILE_PREFIX,
            systemPrompt,
            { dir: dirname(skillPath) },
        );
        const config: Record<string, unknown> = {
            instructions: [instructionFile.path, skillPath],
        };
        if (agentOptions?.type === "opencode" && agentOptions.autoApprove) {
            config.permission = { edit: "allow", bash: "allow", write: "allow" };
        }

        const args: string[] = [];
        if (agentOptions?.type === "opencode") {
            if (agentOptions.model) args.push("--model", agentOptions.model);
        }
        if (prompt) args.push("--prompt", prompt);
        if (nativeSession?.mode === "resume" && nativeSession.id) {
            args.push("--session", nativeSession.id);
        }

        return {
            command: "opencode",
            args,
            env: { OPENCODE_CONFIG_CONTENT: JSON.stringify(config) },
            instructionFile,
        };
    }

    if (type === "pi") {
        const optionArgs: string[] = [];
        if (agentOptions?.type === "pi") {
            if (agentOptions.model) optionArgs.push("--model", agentOptions.model);
            if (agentOptions.thinking && agentOptions.thinking !== "off")
                optionArgs.push("--thinking", agentOptions.thinking);
            if (agentOptions.tools?.trim()) optionArgs.push("--tools", agentOptions.tools.trim());
        }
        return {
            command: "pi",
            args: [
                ...optionArgs,
                "--append-system-prompt",
                systemPrompt,
                // A new session's ID is the session file Taskflow assigned it.
                ...(nativeSession?.id ? ["--session", nativeSession.id] : []),
                ...(prompt ? [prompt] : []),
            ],
        };
    }

    if (type === "kimi") {
        const optionArgs: string[] = [];
        if (agentOptions?.type === "kimi") {
            if (agentOptions.model) optionArgs.push("--model", agentOptions.model);
            if (agentOptions.permissionMode === "auto") optionArgs.push("--auto");
            else if (agentOptions.permissionMode === "yolo") optionArgs.push("--yolo");
        }
        // Kimi has no system-prompt or interactive-prompt CLI channel; the composite
        // prompt is typed into the TUI by the PTY layer via initialInput.
        return {
            command: "kimi",
            args: [
                ...optionArgs,
                ...(nativeSession?.mode === "resume" && nativeSession.id
                    ? ["--session", nativeSession.id]
                    : []),
            ],
            env: { KIMI_CODE_NO_AUTO_UPDATE: "1" },
            initialInput: prompt ? `${systemPrompt}${KIMI_PROMPT_SEPARATOR}${prompt}` : undefined,
        };
    }

    if (type === "antigravity") {
        const instructionFile = resolveAgentInstructionFileSpec(
            `${AGENT_PROMPT_FILE_PREFIX}agy-`,
            systemPrompt,
            { dir: dirname(skillPath), filename: "AGENTS.md" },
        );
        const promptDir = dirname(instructionFile.path);
        const optionArgs: string[] = [];
        const sessionSettings: Record<string, unknown> = {};
        if (agentOptions?.type === "antigravity") {
            if (agentOptions.model) optionArgs.push("--model", agentOptions.model);
            if (
                agentOptions.effort &&
                (ANTIGRAVITY_EFFORT_LEVELS as readonly string[]).includes(agentOptions.effort)
            )
                optionArgs.push("--effort", agentOptions.effort);
            if (
                agentOptions.mode &&
                (ANTIGRAVITY_MODES as readonly string[]).includes(agentOptions.mode)
            ) {
                if (agentOptions.mode === "manual") {
                    sessionSettings.agentMode = "";
                } else {
                    optionArgs.push("--mode", agentOptions.mode);
                }
            }
            if (agentOptions.sandbox === true) {
                optionArgs.push("--sandbox");
            } else if (agentOptions.sandbox === false) {
                sessionSettings.enableTerminalSandbox = false;
            }
            if (agentOptions.dangerouslySkipPermissions)
                optionArgs.push("--dangerously-skip-permissions");
            if (agentOptions.remoteControl) optionArgs.push("--remote-control");
        }
        if (Object.keys(sessionSettings).length > 0) {
            optionArgs.push("--settings", JSON.stringify(sessionSettings));
        }
        return {
            command: "agy",
            args: [
                ...optionArgs,
                "--add-dir",
                promptDir,
                "--add-dir",
                dirname(skillPath),
                ...(nativeSession?.mode === "resume" && nativeSession.id
                    ? ["--conversation", nativeSession.id]
                    : []),
                ...(prompt ? [`--prompt-interactive=${prompt}`] : []),
            ],
            instructionFile,
        };
    }

    if (type !== "codex") {
        // Compile-time unreachable, but persisted data can smuggle removed
        // agent types (e.g. "gemini", "cursor") through casts.
        throw new Error(`Unsupported agent type: ${String(type)}`);
    }

    const optionArgs: string[] = [];
    if (agentOptions?.type === "codex") {
        if (agentOptions.dangerouslyBypassApprovalsAndSandbox) {
            optionArgs.push("--dangerously-bypass-approvals-and-sandbox");
        } else {
            if (
                agentOptions.sandbox &&
                (CODEX_SANDBOX_MODES as readonly string[]).includes(agentOptions.sandbox)
            )
                optionArgs.push("--sandbox", agentOptions.sandbox);
            if (
                agentOptions.approvalPolicy &&
                (CODEX_APPROVAL_POLICIES as readonly string[]).includes(agentOptions.approvalPolicy)
            )
                optionArgs.push("--ask-for-approval", agentOptions.approvalPolicy);
        }
        if (agentOptions.model && agentOptions.model !== "default")
            optionArgs.push("--model", agentOptions.model);
        if (
            agentOptions.reasoningEffort &&
            (CODEX_REASONING_EFFORTS as readonly string[]).includes(agentOptions.reasoningEffort)
        )
            optionArgs.push(
                "-c",
                `model_reasoning_effort="${escapeTomlBasicString(agentOptions.reasoningEffort)}"`,
            );
    }
    return {
        command: "codex",
        args: [
            ...(nativeSession?.mode === "resume" && nativeSession.id
                ? ["resume", nativeSession.id]
                : []),
            ...optionArgs,
            ...(autoCompactTokens !== undefined
                ? ["-c", `${CODEX_AUTO_COMPACT_CONFIG_KEY}=${autoCompactTokens}`]
                : []),
            "-c",
            `developer_instructions="${escapeTomlBasicString(systemPrompt)}"`,
            "-c",
            `skills.config=[{path="${escapeTomlBasicString(skillPath)}", enabled=true}]`,
            ...(prompt ? ["--", prompt] : []),
        ],
    };
}
