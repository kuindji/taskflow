// Taskflow CLI — cross-platform TypeScript reimplementation of taskflow-cli.sh
// Compiled via `bun build --compile` to create a standalone binary.

import { decideAttrScope, type AttrScope } from "./attr-scope";
import { splitAttrArgs } from "./attr-args";
import { consumeFlags } from "./cli-flags";
import { resolve } from "path";
import {
    ACCOUNT_AGENT_TYPES,
    INHERIT_AGENT_ACCOUNT,
    MASTER_OWNER_ID,
    isSavedSessionMode,
} from "@taskflow/shared";
import type {
    ProjectAgentAccountsPatch,
    SavedSessionMode,
    SessionOwnerRef,
} from "@taskflow/shared";

const API_URL = process.env.TASKFLOW_API_URL;

/**
 * A hook of terminal Claude chats: tells the backend which conversation the chat
 * is in. It must be quick and silent and never fail: what a hook prints goes into
 * Claude's context. So it runs before everything else.
 */
if (process.argv[2] === "session" && process.argv[3] === "report-conversation") {
    const id = process.env.TASKFLOW_SESSION_ID;
    setTimeout(() => process.exit(0), 2_000);
    if (API_URL && id) {
        const report = async () =>
            fetch(`${API_URL}/api/sessions/${id}/conversation`, {
                method: "POST",
                headers: {
                    ...authHeaders(),
                    "Content-Type": "application/json",
                    "X-Taskflow-Launch": process.env.TASKFLOW_LAUNCH_ID ?? "",
                },
                body: await Bun.stdin.bytes(),
            });
        await report().catch(() => undefined);
    }
    process.exit(0);
}

if (!API_URL) {
    process.stderr.write("Error: TASKFLOW_API_URL is not set\n");
    process.exit(1);
}

let taskId = process.env.TASKFLOW_TASK_ID ?? "";
let projectId = process.env.TASKFLOW_PROJECT_ID ?? "";
const sessionId = process.env.TASKFLOW_SESSION_ID ?? "";
const flowId = process.env.TASKFLOW_FLOW_ID ?? "";
const actionEntryId = process.env.TASKFLOW_ACTION_ENTRY_ID ?? "";

// --- Helpers ---

function authHeaders(): Record<string, string> {
    const token = process.env.TASKFLOW_API_TOKEN;
    return token ? { Authorization: `Bearer ${token}` } : {};
}

async function api(
    method: string,
    path: string,
    body?: Record<string, unknown>,
    extraHeaders?: Record<string, string>,
    timeoutMs?: number,
): Promise<string> {
    const url = `${API_URL}${path}`;
    const headers: Record<string, string> = authHeaders();
    if (body !== undefined) {
        headers["Content-Type"] = "application/json";
    }
    if (extraHeaders) {
        Object.assign(headers, extraHeaders);
    }
    const resp = await fetch(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
    });
    if (!resp.ok) {
        const text = await resp.text().catch(() => "");
        process.stderr.write(`Error: ${method} ${path} returned ${resp.status}: ${text}\n`);
        process.exit(1);
    }
    return resp.text();
}

function requireTaskId(): string {
    if (!taskId) {
        process.stderr.write("Error: TASKFLOW_TASK_ID is not set\n");
        process.exit(1);
    }
    return taskId;
}

function requireProjectId(): string {
    if (!projectId) {
        process.stderr.write("Error: TASKFLOW_PROJECT_ID is not set\n");
        process.exit(1);
    }
    return projectId;
}

function resolveOwnerId(): string {
    if (taskId) return taskId;
    if (projectId) return projectId;
    process.stderr.write("Error: neither TASKFLOW_TASK_ID nor TASKFLOW_PROJECT_ID is set\n");
    process.exit(1);
}

function requireFlowId(): string {
    if (!flowId) {
        process.stderr.write("Error: TASKFLOW_FLOW_ID is not set (not running as a flow action)\n");
        process.exit(1);
    }
    return flowId;
}

function requireSessionId(): string {
    if (!sessionId) {
        process.stderr.write("Error: TASKFLOW_SESSION_ID is not set\n");
        process.exit(1);
    }
    return sessionId;
}

function ownerField(): Record<string, string> {
    if (taskId) return { taskId };
    if (projectId) return { projectId };
    process.stderr.write("Error: neither TASKFLOW_TASK_ID nor TASKFLOW_PROJECT_ID is set\n");
    process.exit(1);
}

/**
 * The flow run this flow-action session belongs to, as a URL owner id and a
 * request field. A flow started in the master workspace gives its sessions
 * neither id, and flow sessions cannot be moved, so "neither" means master.
 */
function flowOwner(): { ownerId: string; field: Record<string, string | boolean> } {
    if (taskId) return { ownerId: taskId, field: { taskId } };
    if (projectId) return { ownerId: projectId, field: { projectId } };
    return { ownerId: MASTER_OWNER_ID, field: { master: true } };
}

/** The caller's context, for routes that act on "the caller's owner". */
function contextHeaders(): Record<string, string> {
    const headers: Record<string, string> = {};
    if (projectId) headers["X-Taskflow-Project-Id"] = projectId;
    if (taskId) headers["X-Taskflow-Task-Id"] = taskId;
    if (sessionId) headers["X-Taskflow-Session-Id"] = sessionId;
    return headers;
}

/**
 * A moved session's env still names the owner it started in. Unless the
 * caller named one, ask the backend where this session lives now. Any failure
 * (headless sessions are unknown to it) or a reply that names no owner keeps
 * the env values.
 */
async function adoptSessionOwner(): Promise<void> {
    if (ownerFlagGiven || !sessionId) return;
    try {
        const resp = await fetch(`${API_URL}/api/sessions/${sessionId}/owner`, {
            headers: authHeaders(),
        });
        if (!resp.ok) return;
        const owner = (await resp.json()) as SessionOwnerRef;
        if (!owner.taskId && !owner.projectId && owner.master !== true) return;
        taskId = owner.taskId ?? "";
        projectId = owner.projectId ?? "";
    } catch {
        // keep the env values
    }
}

// --- Parse global flags (--task, --project-id) ---
const rawArgs = process.argv.slice(2);
let argIndex = 0;
let ownerFlagGiven = false;

while (argIndex < rawArgs.length) {
    if (rawArgs[argIndex] === "--task") {
        taskId = rawArgs[argIndex + 1] ?? "";
        ownerFlagGiven = true;
        argIndex += 2;
    } else if (rawArgs[argIndex] === "--project-id") {
        projectId = rawArgs[argIndex + 1] ?? "";
        ownerFlagGiven = true;
        argIndex += 2;
    } else {
        break;
    }
}

const cmd = rawArgs[argIndex] ?? "";
const rest = rawArgs.slice(argIndex + 1);

// --- Flag parsing helpers ---

function parseFlags(
    args: string[],
    spec: Record<string, "string" | "boolean">,
): { flags: Record<string, string | boolean>; positional: string[] } {
    const { flags, positional, unknown } = consumeFlags(args, spec);
    if (unknown.length > 0) {
        process.stderr.write(`Error: unknown flag "${unknown[0]}"\n`);
        process.exit(1);
    }
    return { flags, positional };
}

/** The `--mode` of an action or schedule; a create without one follows the machine's default. */
function savedModeFlag(value: string | boolean | undefined): SavedSessionMode | undefined {
    if (value === undefined || isSavedSessionMode(value)) return value;
    process.stderr.write("Error: --mode must be cli, sdk or default\n");
    process.exit(1);
}

// --- Command handlers ---

/** For commands where a word that isn't read could cost a branch: what follows `--` isn't. */
function refuseTerminator(args: string[]): void {
    if (!args.includes("--")) return;
    process.stderr.write('Error: unknown flag "--"\n');
    process.exit(1);
}

/**
 * Whether an option of `task create` has no value. The next option must not be taken for it:
 * without its `--branch` a task would start on a new branch.
 */
function lacksOptionValue(args: string[]): boolean {
    for (let i = 0; i < args.length; i++) {
        const option = args[i];
        if (!["--title", "--init", "--branch", "--parent"].includes(option)) continue;
        const value = args[++i];
        if (value === undefined || /^--[^ ]*$/.test(value)) return true;
        if (option === "--parent" && value === "") return true;
        if (option === "--branch" && (value === "" || value.startsWith("-"))) return true;
    }
    return false;
}

async function handleTask(args: string[]): Promise<void> {
    const subcmd = args[0] ?? "";

    if (subcmd === "worktree") {
        requireTaskId();
        const { flags } = parseFlags(args.slice(1), { disable: "boolean" });
        if (flags.disable) {
            process.stdout.write(
                await api("PATCH", `/api/tasks/${taskId}/worktree`, { enabled: false }),
            );
        } else {
            process.stderr.write("Usage: taskflow-cli task worktree --disable\n");
            process.exit(1);
        }
    } else if (subcmd === "list") {
        requireProjectId();
        process.stdout.write(await api("GET", `/api/projects/${projectId}/tasks`));
    } else if (subcmd === "list-archived") {
        process.stdout.write(await api("GET", "/api/tasks/archived"));
    } else if (subcmd === "create") {
        const first = args[1] ?? "";
        const description = first.startsWith("--") ? "" : first;
        const options = args.slice(first.startsWith("--") ? 1 : 2);
        refuseTerminator(options);
        const { flags } = parseFlags(options, {
            title: "string",
            worktree: "boolean",
            branch: "string",
            init: "string",
            subtask: "boolean",
            parent: "string",
        });
        const branch = typeof flags.branch === "string" ? flags.branch : undefined;
        if (lacksOptionValue(options) || (!description && !branch)) {
            process.stderr.write(
                "Usage: taskflow-cli task create [description] [--title <title>] [--worktree] [--branch <name>] [--init <command>] [--subtask | --parent <taskId>]\n",
            );
            process.exit(1);
        }

        // Top-level by default. `--subtask` nests under the current task,
        // `--parent <id>` under any task; either way the parent's project.
        const parentFlag = typeof flags.parent === "string" ? flags.parent : "";
        if (flags.subtask && parentFlag) {
            process.stderr.write("Error: use either --subtask or --parent, not both\n");
            process.exit(1);
        }
        if (branch && (flags.subtask || parentFlag)) {
            process.stderr.write("Error: --branch is not allowed when creating a subtask\n");
            process.exit(1);
        }
        let parentId: string | undefined;
        if (flags.subtask) {
            if (!taskId) {
                process.stderr.write(
                    "Error: --subtask needs a task context (TASKFLOW_TASK_ID or --task <id>)\n",
                );
                process.exit(1);
            }
            parentId = taskId;
        } else if (parentFlag) {
            parentId = parentFlag;
        }

        if (parentId && flags.worktree) {
            process.stderr.write("Error: --worktree is not allowed when creating a subtask\n");
            process.exit(1);
        }

        let targetProjectId: string;
        if (parentId) {
            const parentRaw = await api("GET", `/api/tasks/${parentId}`);
            const parent = (JSON.parse(parentRaw) as { task?: { projectId?: string } }).task;
            if (!parent?.projectId) {
                process.stderr.write(
                    `Error: parent task not found or missing project: ${parentId}\n`,
                );
                process.exit(1);
            }
            targetProjectId = parent.projectId;
        } else {
            targetProjectId = requireProjectId();
        }

        // An older backend would ignore the branch and make a new one.
        if (branch) {
            const info = JSON.parse(await api("GET", "/api/system/info")) as {
                taskBranches?: boolean;
            };
            if (info.taskBranches !== true) {
                process.stderr.write(
                    "Error: Update Taskflow on this machine to use an existing branch.\n",
                );
                process.exit(1);
            }
        }

        const body: Record<string, unknown> = { description };
        if (flags.title) body.title = flags.title;
        if (flags.worktree || branch) body.worktree = true;
        if (branch) body.branch = branch;
        if (flags.init) body.initCommand = flags.init;
        if (parentId) body.parentId = parentId;
        process.stdout.write(await api("POST", `/api/projects/${targetProjectId}/tasks`, body));
    } else if (subcmd === "update") {
        requireTaskId();
        const { flags } = parseFlags(args.slice(1), {
            title: "string",
            description: "string",
            notes: "string",
            pin: "boolean",
            unpin: "boolean",
        });
        const body: Record<string, unknown> = {};
        if (flags.title !== undefined) body.title = flags.title;
        if (flags.description !== undefined) body.description = flags.description;
        if (flags.notes !== undefined) body.notes = flags.notes;
        if (flags.pin) body.pinned = true;
        if (flags.unpin) body.pinned = false;
        if (Object.keys(body).length === 0) {
            process.stderr.write(
                "Usage: taskflow-cli task update [--title t] [--description d] [--notes n] [--pin] [--unpin]\n",
            );
            process.exit(1);
        }
        process.stdout.write(await api("PATCH", `/api/tasks/${taskId}`, body));
    } else if (subcmd === "archive") {
        requireTaskId();
        process.stdout.write(await api("POST", `/api/tasks/${taskId}/archive`));
    } else if (subcmd === "unarchive") {
        requireTaskId();
        process.stdout.write(await api("POST", `/api/tasks/${taskId}/unarchive`));
    } else if (subcmd === "delete") {
        requireTaskId();
        refuseTerminator(args);
        const { flags } = parseFlags(args.slice(1), {
            "delete-worktree": "boolean",
            "keep-branch": "boolean",
        });
        if (flags["keep-branch"] && !flags["delete-worktree"]) {
            process.stderr.write("Error: --keep-branch needs --delete-worktree\n");
            process.exit(1);
        }
        if (flags["delete-worktree"]) {
            process.stdout.write(
                await api(
                    "DELETE",
                    `/api/tasks/${taskId}`,
                    flags["keep-branch"] ? { deleteWorktreeOnly: true } : { deleteWorktree: true },
                ),
            );
        } else {
            process.stdout.write(await api("DELETE", `/api/tasks/${taskId}`));
        }
    } else {
        // No subcommand — get current task
        requireTaskId();
        process.stdout.write(await api("GET", `/api/tasks/${taskId}`));
    }
}

function resolveAttrScope(flags: Record<string, string | boolean>): AttrScope {
    const taskFlag = typeof flags["task-id"] === "string" ? flags["task-id"] : "";
    const projectFlag = typeof flags["project-id"] === "string" ? flags["project-id"] : "";

    const result = decideAttrScope(taskFlag, projectFlag, taskId, projectId);
    if (!result.ok) {
        if (result.error === "both-flags") {
            process.stderr.write("Error: pass either --task-id or --project-id, not both\n");
        } else {
            process.stderr.write(
                "Error: no attribute scope — set TASKFLOW_TASK_ID or TASKFLOW_PROJECT_ID, or pass --task-id / --project-id\n",
            );
        }
        process.exit(1);
    }
    return result.scope;
}

const ATTR_SCOPE_FLAGS = { "task-id": "string", "project-id": "string" } as const;

async function handleAttr(args: string[]): Promise<void> {
    const subcmd = args[0] ?? "";
    const rest = args.slice(1);

    if (subcmd === "list") {
        const { flagArgs } = splitAttrArgs(rest, 0, 0);
        const { flags, positional: leftover } = parseFlags(flagArgs, {
            ...ATTR_SCOPE_FLAGS,
            own: "boolean",
        });
        if (leftover.length > 0) {
            process.stderr.write(
                "Usage: taskflow-cli attr list [--own] [--task-id <id>] [--project-id <id>]\n",
            );
            process.exit(1);
        }
        const scope = resolveAttrScope(flags);
        const query = flags.own ? "?own=1" : "";
        process.stdout.write(
            await api("GET", `/api/${scope.collection}/${scope.ownerId}/attributes${query}`),
        );
        return;
    }

    if (subcmd === "get") {
        const { positional, flagArgs } = splitAttrArgs(rest, 1, 1);
        const { flags, positional: leftover } = parseFlags(flagArgs, ATTR_SCOPE_FLAGS);
        const attrId = positional[0] ?? "";
        if (!attrId || leftover.length > 0) {
            process.stderr.write("Usage: taskflow-cli attr get <id>\n");
            process.exit(1);
        }
        const scope = resolveAttrScope(flags);
        process.stdout.write(
            await api("GET", `/api/${scope.collection}/${scope.ownerId}/attributes/${attrId}`),
        );
        return;
    }

    if (subcmd === "create") {
        const { positional, flagArgs } = splitAttrArgs(rest, 1, 2);
        const { flags, positional: leftover } = parseFlags(flagArgs, ATTR_SCOPE_FLAGS);
        const name = positional[0] ?? "";
        if (!name || leftover.length > 0) {
            process.stderr.write('Usage: taskflow-cli attr create "<name>" ["<value>"]\n');
            process.exit(1);
        }
        const scope = resolveAttrScope(flags);
        process.stdout.write(
            await api("POST", `/api/${scope.collection}/${scope.ownerId}/attributes`, {
                name,
                value: positional[1] ?? "",
            }),
        );
        return;
    }

    if (subcmd === "set" || subcmd === "rename") {
        const { positional, flagArgs } = splitAttrArgs(rest, 2, 2);
        const { flags, positional: leftover } = parseFlags(flagArgs, ATTR_SCOPE_FLAGS);
        const attrId = positional[0] ?? "";
        const nextValue = positional[1];
        if (!attrId || nextValue === undefined || leftover.length > 0) {
            process.stderr.write(
                subcmd === "set"
                    ? 'Usage: taskflow-cli attr set <id> "<value>"\n'
                    : 'Usage: taskflow-cli attr rename <id> "<name>"\n',
            );
            process.exit(1);
        }
        const scope = resolveAttrScope(flags);
        const body = subcmd === "set" ? { value: nextValue } : { name: nextValue };
        process.stdout.write(
            await api(
                "PATCH",
                `/api/${scope.collection}/${scope.ownerId}/attributes/${attrId}`,
                body,
            ),
        );
        return;
    }

    if (subcmd === "delete") {
        const { positional, flagArgs } = splitAttrArgs(rest, 1, 1);
        const { flags, positional: leftover } = parseFlags(flagArgs, ATTR_SCOPE_FLAGS);
        const attrId = positional[0] ?? "";
        if (!attrId || leftover.length > 0) {
            process.stderr.write("Usage: taskflow-cli attr delete <id>\n");
            process.exit(1);
        }
        const scope = resolveAttrScope(flags);
        process.stdout.write(
            await api("DELETE", `/api/${scope.collection}/${scope.ownerId}/attributes/${attrId}`),
        );
        return;
    }

    process.stderr.write(
        "Usage: taskflow-cli attr <list|get|create|set|rename|delete> [--task-id <id>] [--project-id <id>]\n",
    );
    process.exit(1);
}

async function handleLog(args: string[]): Promise<void> {
    requireTaskId();
    const logType = args[0] ?? "";
    const logMessage = args[1] ?? "";
    if (!logType || !logMessage) {
        process.stderr.write("Usage: taskflow-cli log <type> <message> [--hash <hash>]\n");
        process.exit(1);
    }
    const { flags } = parseFlags(args.slice(2), { hash: "string" });
    const body: Record<string, unknown> = {
        type: logType,
        message: logMessage,
        sessionId,
    };
    if (flags.hash) {
        body.meta = { hash: flags.hash };
    }
    process.stdout.write(await api("POST", `/api/tasks/${taskId}/log`, body));
}

async function handleBrowser(args: string[]): Promise<void> {
    function usage(): never {
        process.stderr.write(
            "Usage: taskflow-cli browser open <url> [--label <label>] [--project|--master] | list [--project|--master] | close <tabId>\n",
        );
        process.exit(1);
    }
    const subcmd = args[0] ?? "";
    if (!subcmd) usage();
    if (subcmd === "close") {
        const id = args[1];
        if (args.length !== 2 || !id) usage();
        process.stdout.write(
            await api("DELETE", `/api/browser/tabs/${id}`, undefined, contextHeaders()),
        );
        return;
    }

    const list = subcmd === "list";
    const rest = subcmd === "open" || list ? args.slice(1) : args;
    const url = list ? undefined : rest.shift();
    if (!list && (!url || url.startsWith("-"))) usage();
    const { flags, positional, unknown } = consumeFlags(rest, {
        project: "boolean",
        master: "boolean",
        ...(!list ? { label: "string" as const } : {}),
    });
    if (
        unknown.length ||
        positional.length ||
        (flags.project && flags.master) ||
        flags.label === ""
    )
        usage();
    const scope = flags.project ? "project" : flags.master ? "master" : undefined;
    if (list) {
        process.stdout.write(
            await api(
                "GET",
                `/api/browser/tabs${scope ? `?scope=${scope}` : ""}`,
                undefined,
                contextHeaders(),
            ),
        );
        return;
    }
    const body: Record<string, unknown> = { url };
    if (flags.label) body.label = flags.label;
    if (scope) body.scope = scope;
    process.stdout.write(await api("POST", "/api/browser/tabs", body, contextHeaders()));
}

async function handleSim(args: string[]): Promise<void> {
    function usage(): never {
        process.stderr.write(
            "Usage: taskflow-cli sim devices [--ios|--android] | open (--ios <device> | --android <avd>) [--label <label>] [--project|--master] | list [--project|--master] | close <tabId>\n",
        );
        process.exit(1);
    }
    const subcmd = args[0] ?? "";
    const subArgs = args.slice(1);
    switch (subcmd) {
        case "devices": {
            const { flags, positional, unknown } = consumeFlags(subArgs, {
                ios: "boolean",
                android: "boolean",
            });
            if (unknown.length || positional.length || (flags.ios && flags.android)) usage();
            const query = flags.ios ? "?platform=ios" : flags.android ? "?platform=android" : "";
            process.stdout.write(
                await api("GET", `/api/sim/devices${query}`, undefined, contextHeaders(), 30_000),
            );
            return;
        }
        case "list": {
            const { flags, positional, unknown } = consumeFlags(subArgs, {
                project: "boolean",
                master: "boolean",
            });
            if (unknown.length || positional.length || (flags.project && flags.master)) usage();
            const scope = flags.project ? "project" : flags.master ? "master" : undefined;
            process.stdout.write(
                await api(
                    "GET",
                    `/api/sim/tabs${scope ? `?scope=${scope}` : ""}`,
                    undefined,
                    contextHeaders(),
                    30_000,
                ),
            );
            return;
        }
        case "close": {
            const id = subArgs[0];
            if (subArgs.length !== 1 || !id) usage();
            process.stdout.write(
                await api(
                    "DELETE",
                    `/api/sim/tabs/${encodeURIComponent(id)}`,
                    undefined,
                    contextHeaders(),
                    30_000,
                ),
            );
            return;
        }
        case "open": {
            const { flags, positional, unknown } = consumeFlags(subArgs, {
                ios: "string",
                android: "string",
                label: "string",
                project: "boolean",
                master: "boolean",
            });
            const hasIos = flags.ios !== undefined;
            const hasAndroid = flags.android !== undefined;
            if (
                unknown.length ||
                positional.length ||
                (hasIos && hasAndroid) ||
                (!hasIos && !hasAndroid) ||
                flags.ios === "" ||
                flags.android === "" ||
                flags.label === "" ||
                (flags.project && flags.master)
            ) {
                usage();
            }
            const platform = hasIos ? "ios" : "android";
            const device = hasIos ? flags.ios : flags.android;
            const scope = flags.project ? "project" : flags.master ? "master" : undefined;
            const body: Record<string, unknown> = { platform, device };
            if (flags.label) body.label = flags.label;
            if (scope) body.scope = scope;
            process.stdout.write(
                await api("POST", "/api/sim/tabs", body, contextHeaders(), 120_000),
            );
            return;
        }
        default:
            usage();
    }
}

async function handleAction(args: string[]): Promise<void> {
    const subcmd = args[0] ?? "";
    const subArgs = args.slice(1);

    switch (subcmd) {
        case "complete": {
            requireFlowId();
            process.stdout.write(
                await api("POST", "/api/flow/action-complete", {
                    ...flowOwner().field,
                    flowId,
                    sessionId,
                }),
            );
            break;
        }
        case "list":
            process.stdout.write(await api("GET", "/api/flow-actions"));
            break;
        case "get": {
            const actionId = subArgs[0] ?? "";
            if (!actionId) {
                process.stderr.write("Usage: taskflow-cli action get <id>\n");
                process.exit(1);
            }
            process.stdout.write(
                await api("GET", `/api/flow-actions/${encodeURIComponent(actionId)}`),
            );
            break;
        }
        case "create": {
            const { flags } = parseFlags(subArgs, {
                name: "string",
                prompt: "string",
                "session-type": "string",
                mode: "string",
                standalone: "boolean",
            });
            const sessionMode = savedModeFlag(flags.mode);
            if (!flags.name || !flags.prompt) {
                process.stderr.write(
                    "Usage: taskflow-cli action create --name <name> --prompt <prompt> [--session-type claude] [--mode cli|sdk|default] [--standalone]\n",
                );
                process.exit(1);
            }
            const now = new Date().toISOString();
            const body: Record<string, unknown> = {
                id: crypto.randomUUID(),
                name: flags.name,
                prompt: flags.prompt,
                sessionType: flags["session-type"] || "claude",
                standalone: flags.standalone ?? false,
                createdAt: now,
                updatedAt: now,
            };
            if (projectId) body.projectId = projectId;
            if (body.sessionType !== "shell") body.sessionMode = sessionMode ?? "default";
            process.stdout.write(await api("POST", "/api/flow-actions", body));
            break;
        }
        case "update": {
            const actionId = subArgs[0] ?? "";
            if (!actionId) {
                process.stderr.write(
                    "Usage: taskflow-cli action update <id> [--name n] [--prompt p] [--session-type t] [--mode cli|sdk|default] [--standalone] [--no-standalone]\n",
                );
                process.exit(1);
            }
            const { flags } = parseFlags(subArgs.slice(1), {
                name: "string",
                prompt: "string",
                "session-type": "string",
                mode: "string",
                standalone: "boolean",
                "no-standalone": "boolean",
            });
            const sessionMode = savedModeFlag(flags.mode);
            const overlay: Record<string, unknown> = {};
            if (flags.name !== undefined) overlay.name = flags.name;
            if (flags.prompt !== undefined) overlay.prompt = flags.prompt;
            if (flags["session-type"] !== undefined) overlay.sessionType = flags["session-type"];
            if (sessionMode) overlay.sessionMode = sessionMode;
            if (flags.standalone) overlay.standalone = true;
            if (flags["no-standalone"]) overlay.standalone = false;
            if (Object.keys(overlay).length === 0) {
                process.stderr.write("No update fields provided\n");
                process.exit(1);
            }
            process.stdout.write(
                await api("PATCH", `/api/flow-actions/${encodeURIComponent(actionId)}`, overlay),
            );
            break;
        }
        case "delete": {
            const actionId = subArgs[0] ?? "";
            if (!actionId) {
                process.stderr.write("Usage: taskflow-cli action delete <id>\n");
                process.exit(1);
            }
            process.stdout.write(await api("DELETE", `/api/flow-actions/${actionId}`));
            break;
        }
        case "run": {
            const actionId = subArgs[0] ?? "";
            if (!actionId) {
                process.stderr.write(
                    "Usage: taskflow-cli action run <id> [--prompt <prompt>] [--label <label>]\n",
                );
                process.exit(1);
            }
            const { flags } = parseFlags(subArgs.slice(1), { prompt: "string", label: "string" });
            const body: Record<string, unknown> = ownerField();
            if (flags.prompt) body.prompt = flags.prompt;
            if (flags.label) body.label = flags.label;
            process.stdout.write(
                await api("POST", `/api/flow-actions/${actionId}/run`, body, contextHeaders()),
            );
            break;
        }
        default:
            process.stderr.write(
                "Usage: taskflow-cli action <complete|list|get|create|update|delete|run>\n",
            );
            process.exit(1);
    }
}

async function handleArtifact(args: string[]): Promise<void> {
    requireFlowId();
    const { ownerId, field: of } = flowOwner();
    const subcmd = args[0] ?? "";
    const subArgs = args.slice(1);

    switch (subcmd) {
        case "save": {
            const artifactType = subArgs[0] ?? "";
            if (!artifactType) {
                process.stderr.write(
                    "Usage: taskflow-cli artifact save <type> --path <path> | --text <text>\n",
                );
                process.exit(1);
            }
            const { flags } = parseFlags(subArgs.slice(1), { path: "string", text: "string" });
            if (flags.path && flags.text) {
                process.stderr.write("Use either --path or --text, not both\n");
                process.exit(1);
            }
            if (!flags.path && !flags.text) {
                process.stderr.write("Either --path or --text is required\n");
                process.exit(1);
            }
            const body: Record<string, unknown> = {
                ...of,
                flowId,
                actionEntryId,
                sessionId,
                type: artifactType,
            };
            // The backend serves the file to clients later, without this
            // session's working directory, so store it absolute.
            // A bare `--path` (no value) is sent as is, for the backend to refuse.
            if (flags.path) {
                body.path = typeof flags.path === "string" ? resolve(flags.path) : flags.path;
            }
            if (flags.text) body.text = flags.text;
            process.stdout.write(await api("POST", "/api/flow/artifact", body));
            break;
        }
        case "list":
            process.stdout.write(await api("GET", `/api/flow/artifact/${ownerId}/${flowId}`));
            break;
        case "get": {
            const artifactType = subArgs[0] ?? "";
            if (!artifactType) {
                process.stderr.write("Usage: taskflow-cli artifact get <type>\n");
                process.exit(1);
            }
            process.stdout.write(
                await api(
                    "GET",
                    `/api/flow/artifact/${ownerId}/${flowId}/${encodeURIComponent(artifactType)}`,
                ),
            );
            break;
        }
        default:
            process.stderr.write("Usage: taskflow-cli artifact <save|list|get>\n");
            process.exit(1);
    }
}

async function handleFlow(args: string[]): Promise<void> {
    const subcmd = args[0] ?? "";
    const subArgs = args.slice(1);

    switch (subcmd) {
        case "complete": {
            requireFlowId();
            // Unlike "action complete", the session id is required: completeFlow only
            // acts when it matches the current action's session, so an empty value
            // would post successfully, do nothing, and still print {"success":true}.
            requireSessionId();
            process.stdout.write(
                await api("POST", "/api/flow/complete", {
                    ...flowOwner().field,
                    flowId,
                    sessionId,
                }),
            );
            break;
        }
        case "input": {
            requireFlowId();
            const { ownerId } = flowOwner();
            const inputId = subArgs[0] ?? "";
            if (inputId) {
                process.stdout.write(
                    await api("GET", `/api/flow/input/${ownerId}/${flowId}/${inputId}`),
                );
            } else {
                process.stdout.write(await api("GET", `/api/flow/input/${ownerId}/${flowId}`));
            }
            break;
        }
        case "list":
            process.stdout.write(await api("GET", "/api/flows"));
            break;
        case "actions":
            process.stdout.write(await api("GET", "/api/flow-actions"));
            break;
        case "start": {
            const startFlowId = subArgs[0] ?? "";
            if (!startFlowId) {
                process.stderr.write(
                    "Usage: taskflow-cli flow start <flowId> [--input key=value ...]\n",
                );
                process.exit(1);
            }
            resolveOwnerId(); // validates
            const body: Record<string, unknown> = {
                ...ownerField(),
                flowId: startFlowId,
            };
            // Collect --input key=value pairs
            const inputValues: Record<string, string> = {};
            let i = 1;
            while (i < subArgs.length) {
                if (subArgs[i] === "--input") {
                    const kv = subArgs[i + 1] ?? "";
                    const eqIdx = kv.indexOf("=");
                    if (eqIdx > 0) {
                        inputValues[kv.slice(0, eqIdx)] = kv.slice(eqIdx + 1);
                    }
                    i += 2;
                } else {
                    i++;
                }
            }
            if (Object.keys(inputValues).length > 0) {
                body.inputValues = inputValues;
            }
            process.stdout.write(await api("POST", "/api/flows/start", body));
            break;
        }
        case "stop": {
            const { ownerId } = flowOwner();
            const fId = subArgs[0] ?? "";
            if (!fId) {
                process.stderr.write("Usage: taskflow-cli flow stop <flowId>\n");
                process.exit(1);
            }
            process.stdout.write(await api("POST", `/api/flows/${ownerId}/${fId}/stop`));
            break;
        }
        case "pause": {
            const { ownerId } = flowOwner();
            const fId = subArgs[0] ?? "";
            if (!fId) {
                process.stderr.write("Usage: taskflow-cli flow pause <flowId>\n");
                process.exit(1);
            }
            process.stdout.write(await api("POST", `/api/flows/${ownerId}/${fId}/pause`));
            break;
        }
        case "resume": {
            const { ownerId } = flowOwner();
            const fId = subArgs[0] ?? "";
            if (!fId) {
                process.stderr.write("Usage: taskflow-cli flow resume <flowId>\n");
                process.exit(1);
            }
            process.stdout.write(await api("POST", `/api/flows/${ownerId}/${fId}/resume`));
            break;
        }
        case "skip": {
            const { ownerId } = flowOwner();
            const fId = subArgs[0] ?? "";
            if (!fId) {
                process.stderr.write("Usage: taskflow-cli flow skip <flowId>\n");
                process.exit(1);
            }
            process.stdout.write(await api("POST", `/api/flows/${ownerId}/${fId}/skip`));
            break;
        }
        case "jump": {
            const { ownerId } = flowOwner();
            const fId = subArgs[0] ?? "";
            const actionIndex = subArgs[1] ?? "";
            if (!fId || !actionIndex) {
                process.stderr.write("Usage: taskflow-cli flow jump <flowId> <actionIndex>\n");
                process.exit(1);
            }
            const idx = Number(actionIndex);
            if (!Number.isInteger(idx) || idx < 0) {
                process.stderr.write("Error: actionIndex must be a non-negative integer\n");
                process.exit(1);
            }
            process.stdout.write(
                await api("POST", `/api/flows/${ownerId}/${fId}/jump`, { actionIndex: idx }),
            );
            break;
        }
        case "status": {
            const { ownerId } = flowOwner();
            const fId = subArgs[0] ?? "";
            if (fId) {
                process.stdout.write(await api("GET", `/api/flow-runs/${ownerId}/${fId}`));
            } else {
                process.stdout.write(await api("GET", `/api/flow-runs/${ownerId}`));
            }
            break;
        }
        case "get": {
            const fId = subArgs[0] ?? "";
            if (!fId) {
                process.stderr.write("Usage: taskflow-cli flow get <id>\n");
                process.exit(1);
            }
            process.stdout.write(await api("GET", `/api/flows/${encodeURIComponent(fId)}`));
            break;
        }
        case "create": {
            // "action" belongs in the spec even though the repeated values are
            // collected manually below: parseFlags exits 1 on any flag it does not
            // know, so omitting it made "flow create --action <id>" unusable.
            const { flags } = parseFlags(subArgs, {
                name: "string",
                description: "string",
                action: "string",
                loop: "boolean",
                "no-loop": "boolean",
            });
            if (flags.loop === true && flags["no-loop"] === true) {
                process.stderr.write("Error: --loop and --no-loop are mutually exclusive\n");
                process.exit(1);
            }
            const loopFlag =
                flags.loop === true ? true : flags["no-loop"] === true ? false : undefined;
            // Collect --action flags manually since parseFlags doesn't handle repeated flags
            const actionIds: string[] = [];
            let j = 0;
            while (j < subArgs.length) {
                if (subArgs[j] === "--action") {
                    actionIds.push(subArgs[j + 1] ?? "");
                    j += 2;
                } else {
                    j++;
                }
            }
            if (!flags.name) {
                process.stderr.write(
                    "Usage: taskflow-cli flow create --name <name> --description <desc> [--action <actionId> ...] [--loop|--no-loop]\n",
                );
                process.exit(1);
            }
            const now = new Date().toISOString();
            const actions = actionIds.map((aid) => ({
                id: crypto.randomUUID(),
                actionId: aid,
            }));
            const body: Record<string, unknown> = {
                id: crypto.randomUUID(),
                name: flags.name,
                description: flags.description ?? "",
                actions,
                createdAt: now,
                updatedAt: now,
            };
            if (projectId) body.projectId = projectId;
            // Left off entirely when neither flag is given, rather than written as
            // undefined, so the payload matches the shell CLI's byte for byte.
            if (loopFlag !== undefined) body.loop = loopFlag;
            process.stdout.write(await api("POST", "/api/flows", body));
            break;
        }
        case "update": {
            const fId = subArgs[0] ?? "";
            if (!fId) {
                process.stderr.write(
                    "Usage: taskflow-cli flow update <id> [--name n] [--description d]\n",
                );
                process.exit(1);
            }
            const { flags } = parseFlags(subArgs.slice(1), {
                name: "string",
                description: "string",
            });
            const overlay: Record<string, unknown> = {};
            if (flags.name !== undefined) overlay.name = flags.name;
            if (flags.description !== undefined) overlay.description = flags.description;
            if (Object.keys(overlay).length === 0) {
                process.stderr.write("No update fields provided\n");
                process.exit(1);
            }
            process.stdout.write(
                await api("PATCH", `/api/flows/${encodeURIComponent(fId)}`, overlay),
            );
            break;
        }
        case "delete": {
            const fId = subArgs[0] ?? "";
            if (!fId) {
                process.stderr.write("Usage: taskflow-cli flow delete <id>\n");
                process.exit(1);
            }
            process.stdout.write(await api("DELETE", `/api/flows/${fId}`));
            break;
        }
        default:
            process.stderr.write(
                "Usage: taskflow-cli flow <list|get|actions|create|update|delete|start|stop|pause|resume|skip|jump|run|runs|input|complete>\n",
            );
            process.exit(1);
    }
}

async function handleNotify(args: string[]): Promise<void> {
    const message = args[0] ?? "";
    if (!message) {
        process.stderr.write("Usage: taskflow-cli notify <message>\n");
        process.exit(1);
    }
    requireProjectId();
    requireSessionId();
    process.stdout.write(await api("POST", "/api/notifications", { message }, contextHeaders()));
}

async function handleProject(args: string[]): Promise<void> {
    const subcmd = args[0] ?? "";
    const subArgs = args.slice(1);

    switch (subcmd) {
        case "list":
            process.stdout.write(await api("GET", "/api/projects"));
            break;
        case "add": {
            const projPath = subArgs[0] ?? "";
            if (!projPath) {
                process.stderr.write("Usage: taskflow-cli project add <path> [--name <name>]\n");
                process.exit(1);
            }
            const { flags } = parseFlags(subArgs.slice(1), { name: "string" });
            // The backend's working directory is not the caller's.
            const body: Record<string, unknown> = { path: resolve(projPath) };
            if (flags.name) body.name = flags.name;
            process.stdout.write(await api("POST", "/api/projects", body));
            break;
        }
        case "remove": {
            const projId = subArgs[0] ?? "";
            if (!projId) {
                process.stderr.write("Usage: taskflow-cli project remove <id>\n");
                process.exit(1);
            }
            process.stdout.write(await api("DELETE", `/api/projects/${projId}`));
            break;
        }
        case "update": {
            const projId = subArgs[0] ?? "";
            if (!projId) {
                process.stderr.write(
                    "Usage: taskflow-cli project update <id> [--name n] [--path p] [--hidden] [--visible] [--claude-account a] [--codex-account a]\n",
                );
                process.exit(1);
            }
            const { flags } = parseFlags(subArgs.slice(1), {
                name: "string",
                path: "string",
                hidden: "boolean",
                visible: "boolean",
                "claude-account": "string",
                "codex-account": "string",
            });
            const body: Record<string, unknown> = {};
            if (flags.name !== undefined) body.name = flags.name;
            if (flags.path !== undefined)
                body.path =
                    typeof flags.path === "string" && flags.path ? resolve(flags.path) : flags.path;
            if (flags.hidden) body.hidden = true;
            if (flags.visible) body.hidden = false;
            const agentAccounts: ProjectAgentAccountsPatch = {};
            for (const agent of ACCOUNT_AGENT_TYPES) {
                const value = flags[`${agent}-account`];
                if (typeof value === "string" && value) {
                    agentAccounts[agent] = value === INHERIT_AGENT_ACCOUNT ? null : value;
                }
            }
            if (Object.keys(agentAccounts).length > 0) body.agentAccounts = agentAccounts;
            if (Object.keys(body).length === 0) {
                process.stderr.write("No update fields provided\n");
                process.exit(1);
            }
            process.stdout.write(await api("PATCH", `/api/projects/${projId}`, body));
            break;
        }
        case "fork": {
            const projId = subArgs[0] ?? "";
            const branch = subArgs[1] ?? "";
            if (!projId || !branch) {
                process.stderr.write(
                    "Usage: taskflow-cli project fork <id> <branch> [--folder <name>]\n",
                );
                process.exit(1);
            }
            const { flags } = parseFlags(subArgs.slice(2), { folder: "string" });
            const body: Record<string, unknown> = { branch };
            if (flags.folder) body.folderName = flags.folder;
            process.stdout.write(await api("POST", `/api/projects/${projId}/fork`, body));
            break;
        }
        case "move": {
            const projId = subArgs[0] ?? "";
            if (!projId) {
                process.stderr.write(
                    "Usage: taskflow-cli project move <id> (--to <n> | --before <id> | --after <id>)\n",
                );
                process.exit(1);
            }
            const { flags } = parseFlags(subArgs.slice(1), {
                to: "string",
                before: "string",
                after: "string",
            });
            const target: { to?: number; before?: string; after?: string } = {};
            if (typeof flags.to === "string") {
                const n = Number.parseInt(flags.to, 10);
                if (Number.isNaN(n)) {
                    process.stderr.write("--to must be a number\n");
                    process.exit(1);
                }
                target.to = n;
            } else if (typeof flags.before === "string") {
                target.before = flags.before;
            } else if (typeof flags.after === "string") {
                target.after = flags.after;
            } else {
                process.stderr.write("One of --to, --before, or --after is required\n");
                process.exit(1);
            }
            process.stdout.write(
                await api("POST", `/api/projects/${encodeURIComponent(projId)}/move`, target),
            );
            break;
        }
        default:
            process.stderr.write(
                "Usage: taskflow-cli project <list|add|remove|update|fork|move>\n",
            );
            process.exit(1);
    }
}

async function handleSchedule(args: string[]): Promise<void> {
    const subcmd = args[0] ?? "";
    const subArgs = args.slice(1);

    switch (subcmd) {
        case "complete": {
            requireSessionId();
            process.stdout.write(await api("POST", "/api/schedules/complete", { sessionId }));
            break;
        }
        case "list": {
            if (projectId) {
                process.stdout.write(await api("GET", `/api/schedules?projectId=${projectId}`));
            } else {
                process.stdout.write(await api("GET", "/api/schedules"));
            }
            break;
        }
        case "create": {
            requireProjectId();
            const { flags } = parseFlags(subArgs, {
                expression: "string",
                type: "string",
                prompt: "string",
                "condition-script": "string",
                name: "string",
                timeout: "string",
                agent: "string",
                mode: "string",
            });
            const sessionMode = savedModeFlag(flags.mode);
            if (!flags.expression) {
                process.stderr.write(
                    "Usage: taskflow-cli schedule create --expression <expr> [--type cron|rate] [--prompt p] [--condition-script script] [--name n] [--timeout m] [--agent type] [--mode cli|sdk|default]\n",
                );
                process.exit(1);
            }
            const body: Record<string, unknown> = {
                projectId,
                expression: flags.expression,
                expressionType: flags.type || "rate",
            };
            if (flags.prompt) body.prompt = flags.prompt;
            if (flags["condition-script"] !== undefined)
                body.conditionScript = flags["condition-script"];
            if (flags.name) body.name = flags.name;
            if (flags.timeout) {
                const t = Number(flags.timeout);
                if (!Number.isInteger(t) || t <= 0) {
                    process.stderr.write("Error: timeout must be a positive integer (minutes)\n");
                    process.exit(1);
                }
                body.timeout = t;
            }
            if (flags.agent) body.agentType = flags.agent;
            if (flags.agent !== "shell") body.sessionMode = sessionMode ?? "default";
            process.stdout.write(await api("POST", "/api/schedules", body));
            break;
        }
        case "update": {
            const schedId = subArgs[0] ?? "";
            if (!schedId) {
                process.stderr.write(
                    "Usage: taskflow-cli schedule update <id> [--name n] [--prompt p] [--condition-script script] [--expression e] [--type cron|rate] [--timeout m] [--mode cli|sdk|default] [--enable] [--disable]\n",
                );
                process.exit(1);
            }
            const { flags } = parseFlags(subArgs.slice(1), {
                name: "string",
                prompt: "string",
                "condition-script": "string",
                expression: "string",
                type: "string",
                timeout: "string",
                mode: "string",
                enable: "boolean",
                disable: "boolean",
            });
            const sessionMode = savedModeFlag(flags.mode);
            const body: Record<string, unknown> = {};
            if (flags.name !== undefined) body.name = flags.name;
            if (flags.prompt !== undefined) body.prompt = flags.prompt;
            if (flags["condition-script"] !== undefined)
                body.conditionScript = flags["condition-script"];
            if (flags.expression !== undefined) body.expression = flags.expression;
            if (flags.type !== undefined) body.expressionType = flags.type;
            if (flags.timeout !== undefined) {
                const t = Number(flags.timeout);
                if (!Number.isInteger(t) || t <= 0) {
                    process.stderr.write("Error: timeout must be a positive integer (minutes)\n");
                    process.exit(1);
                }
                body.timeout = t;
            }
            if (sessionMode) body.sessionMode = sessionMode;
            if (flags.enable) body.enabled = true;
            if (flags.disable) body.enabled = false;
            if (Object.keys(body).length === 0) {
                process.stderr.write("No update fields provided\n");
                process.exit(1);
            }
            process.stdout.write(await api("PATCH", `/api/schedules/${schedId}`, body));
            break;
        }
        case "delete": {
            const schedId = subArgs[0] ?? "";
            if (!schedId) {
                process.stderr.write("Usage: taskflow-cli schedule delete <id>\n");
                process.exit(1);
            }
            process.stdout.write(await api("DELETE", `/api/schedules/${schedId}`));
            break;
        }
        case "trigger": {
            const schedId = subArgs[0] ?? "";
            if (!schedId) {
                process.stderr.write("Usage: taskflow-cli schedule trigger <id>\n");
                process.exit(1);
            }
            process.stdout.write(await api("POST", `/api/schedules/${schedId}/trigger`));
            break;
        }
        default:
            process.stderr.write(
                "Usage: taskflow-cli schedule <complete|list|create|update|delete|trigger>\n",
            );
            process.exit(1);
    }
}

async function handleAgent(args: string[]): Promise<void> {
    const subcmd = args[0] ?? "";
    const subArgs = args.slice(1);

    switch (subcmd) {
        case "list":
            process.stdout.write(await api("GET", "/api/agents"));
            break;
        case "limits":
            process.stdout.write(await api("GET", "/api/usage-limits"));
            break;
        case "run": {
            // First positional arg is agent type (optional — if it starts with --, it's a flag)
            let agentType = "";
            let flagArgs = subArgs;
            if (subArgs.length > 0 && !subArgs[0].startsWith("--")) {
                agentType = subArgs[0];
                flagArgs = subArgs.slice(1);
            }

            const { flags } = parseFlags(flagArgs, {
                prompt: "string",
                task: "string",
                project: "string",
                label: "string",
                model: "string",
                account: "string",
                "session-mode": "string",
                // Claude
                "dangerously-skip-permissions": "boolean",
                "permission-mode": "string",
                effort: "string",
                // Codex / Antigravity
                sandbox: agentType === "antigravity" ? "boolean" : "string",
                "approval-policy": "string",
                "reasoning-effort": "string",
                "dangerously-bypass-approvals-and-sandbox": "boolean",
                "full-auto": "boolean",
                yolo: "boolean",
                // OpenCode
                "auto-approve": "boolean",
                // Antigravity
                mode: "string",
                "remote-control": "boolean",
            });

            const sessionMode = flags["session-mode"];
            if (sessionMode !== undefined && sessionMode !== "cli" && sessionMode !== "sdk") {
                process.stderr.write('Error: --session-mode must be "cli" or "sdk"\n');
                process.exit(1);
            }

            // An explicit --task carries its own project (the backend resolves
            // it), and an explicit --project starts a project-level session.
            // Only with neither does the caller's own owner apply.
            const taskFlag = typeof flags.task === "string" ? flags.task : "";
            const projectFlag = typeof flags.project === "string" ? flags.project : "";
            const body: Record<string, unknown> = {};
            if (taskFlag) {
                body.taskId = taskFlag;
                if (projectFlag) body.projectId = projectFlag;
            } else if (projectFlag) {
                body.projectId = projectFlag;
            } else {
                body.projectId = requireProjectId();
                if (taskId) body.taskId = taskId;
            }
            if (agentType) body.type = agentType;
            if (flags.prompt) body.prompt = flags.prompt;
            if (flags.label) body.label = flags.label;
            if (sessionMode) body.mode = sessionMode;

            // Build agentOptions
            const agentOptions: Record<string, unknown> = {};
            if (agentType) agentOptions.type = agentType;

            if (agentType === "claude") {
                if (flags["dangerously-skip-permissions"])
                    agentOptions.permissionMode = "bypassPermissions";
                if (flags["permission-mode"])
                    agentOptions.permissionMode = flags["permission-mode"];
                if (flags.effort) agentOptions.effort = flags.effort;
            } else if (agentType === "codex") {
                if (flags["full-auto"]) {
                    agentOptions.sandbox = "workspace-write";
                    agentOptions.approvalPolicy = "on-request";
                }
                if (flags.yolo || flags["dangerously-bypass-approvals-and-sandbox"])
                    agentOptions.dangerouslyBypassApprovalsAndSandbox = true;
                if (flags.sandbox) agentOptions.sandbox = flags.sandbox;
                if (flags["approval-policy"])
                    agentOptions.approvalPolicy = flags["approval-policy"];
                if (flags["reasoning-effort"])
                    agentOptions.reasoningEffort = flags["reasoning-effort"];
            } else if (agentType === "opencode") {
                if (flags["auto-approve"]) agentOptions.autoApprove = true;
            } else if (agentType === "antigravity") {
                if (flags.mode) agentOptions.mode = flags.mode;
                if (flags.effort) agentOptions.effort = flags.effort;
                if (flags.sandbox) agentOptions.sandbox = true;
                if (flags["dangerously-skip-permissions"])
                    agentOptions.dangerouslySkipPermissions = true;
                if (flags["remote-control"]) agentOptions.remoteControl = true;
            }

            // With no agent named, the account goes to the backend's default
            // agent, which ignores it unless that agent has accounts.
            if (flags.account && (!agentType || agentType === "claude" || agentType === "codex")) {
                agentOptions.account = flags.account;
            }

            if (flags.model) agentOptions.model = flags.model;

            if (Object.keys(agentOptions).length > 0) {
                body.agentOptions = agentOptions;
            }

            process.stdout.write(await api("POST", "/api/sessions", body, contextHeaders()));
            break;
        }
        default:
            process.stderr.write("Usage: taskflow-cli agent <list|limits|run>\n");
            process.exit(1);
    }
}

async function handleSession(args: string[]): Promise<void> {
    const subcmd = args[0] ?? "";
    const subArgs = args.slice(1);

    switch (subcmd) {
        case "rename": {
            const sessId = subArgs[0] ?? "";
            const label = subArgs[1] ?? "";
            if (!sessId || !label) {
                process.stderr.write("Usage: taskflow-cli session rename <sessionId> <label>\n");
                process.exit(1);
            }
            process.stdout.write(await api("POST", `/api/sessions/${sessId}/rename`, { label }));
            break;
        }
        case "snapshot": {
            const sessId = subArgs[0] ?? "";
            if (!sessId) {
                process.stderr.write("Usage: taskflow-cli session snapshot <sessionId>\n");
                process.exit(1);
            }
            process.stdout.write(await api("GET", `/api/sessions/${sessId}/snapshot`));
            break;
        }
        case "close": {
            const sessId = subArgs[0] || sessionId;
            if (!sessId) {
                process.stderr.write("Usage: taskflow-cli session close [sessionId]\n");
                process.stderr.write(
                    "  If no sessionId is provided, closes the current session (using TASKFLOW_SESSION_ID).\n",
                );
                process.exit(1);
            }
            process.stdout.write(await api("POST", `/api/sessions/${sessId}/done`));
            break;
        }
        case "status": {
            const sessId = subArgs[0] ?? "";
            if (!sessId) {
                process.stderr.write("Usage: taskflow-cli session status <sessionId>\n");
                process.exit(1);
            }
            process.stdout.write(await api("GET", `/api/sessions/${sessId}/status`));
            break;
        }
        case "input": {
            const sessId = subArgs[0] ?? "";
            // Remaining args (except --raw) form the message
            let rawFlag = false;
            const msgParts: string[] = [];
            for (const arg of subArgs.slice(1)) {
                if (arg === "--raw") {
                    rawFlag = true;
                } else {
                    msgParts.push(arg);
                }
            }
            const sessMsg = msgParts.join(" ");
            if (!sessId || !sessMsg) {
                process.stderr.write(
                    "Usage: taskflow-cli session input <sessionId> <message> [--raw]\n",
                );
                process.exit(1);
            }
            process.stdout.write(
                await api("POST", `/api/sessions/${sessId}/input`, { data: sessMsg, raw: rawFlag }),
            );
            break;
        }
        case "tail": {
            const sessId = subArgs[0] ?? "";
            if (!sessId) {
                process.stderr.write("Usage: taskflow-cli session tail <sessionId> [--lines N]\n");
                process.exit(1);
            }
            const { flags } = parseFlags(subArgs.slice(1), { lines: "string" });
            const lines = flags.lines ? Number(flags.lines) : 100;
            process.stdout.write(await api("GET", `/api/sessions/${sessId}/tail?lines=${lines}`));
            break;
        }
        case "move": {
            const usage =
                "Usage: taskflow-cli session move --task <id> | --project <id> | --master [--session <id>]\n";
            // consumeFlags keeps only the last of a repeated flag, so count
            // the target flags here to reject `--task a --task b` like the sh CLI.
            const targetFlags = subArgs.filter(
                (arg) => arg === "--task" || arg === "--project" || arg === "--master",
            );
            const { flags, positional, unknown } = consumeFlags(subArgs, {
                task: "string",
                project: "string",
                master: "boolean",
                session: "string",
            });
            const target: SessionOwnerRef | null =
                typeof flags.task === "string"
                    ? { taskId: flags.task }
                    : typeof flags.project === "string"
                      ? { projectId: flags.project }
                      : flags.master === true
                        ? { master: true }
                        : null;
            const sessId = typeof flags.session === "string" ? flags.session : sessionId;
            if (
                targetFlags.length !== 1 ||
                positional.length > 0 ||
                unknown.length > 0 ||
                !target ||
                !sessId
            ) {
                process.stderr.write(usage);
                process.exit(1);
            }
            process.stdout.write(await api("POST", `/api/sessions/${sessId}/move`, { ...target }));
            break;
        }
        case "list":
            process.stdout.write(await api("GET", "/api/chats", undefined, contextHeaders()));
            break;
        case "messages": {
            const { flags, positional, unknown } = consumeFlags(subArgs, {
                limit: "string",
                before: "string",
            });
            const [sessId] = positional;
            if (
                !sessId ||
                positional.length > 1 ||
                unknown.length > 0 ||
                flags.limit === "" ||
                flags.before === ""
            ) {
                process.stderr.write(
                    "Usage: taskflow-cli session messages <sessionId> [--limit N] [--before <messageId>]\n",
                );
                process.exit(1);
            }
            const query = new URLSearchParams();
            if (flags.limit) query.set("limit", String(flags.limit));
            if (flags.before) query.set("before", String(flags.before));
            const search = query.size > 0 ? `?${query.toString()}` : "";
            process.stdout.write(
                await api(
                    "GET",
                    `/api/chats/${sessId}/messages${search}`,
                    undefined,
                    contextHeaders(),
                ),
            );
            break;
        }
        case "send": {
            const sessId = subArgs[0] ?? "";
            const text = subArgs.slice(1).join(" ");
            if (!sessId || !text) {
                process.stderr.write("Usage: taskflow-cli session send <sessionId> <message>\n");
                process.exit(1);
            }
            process.stdout.write(
                await api("POST", `/api/chats/${sessId}/messages`, { text }, contextHeaders()),
            );
            break;
        }
        default:
            process.stderr.write(
                "Usage: taskflow-cli session <list|messages|send|rename|snapshot|close|status|input|tail|move>\n",
            );
            process.exit(1);
    }
}

async function handleSystem(args: string[]): Promise<void> {
    const subcmd = args[0] ?? "";
    switch (subcmd) {
        case "info":
            process.stdout.write(await api("GET", "/api/system/info"));
            break;
        case "shells":
            process.stdout.write(await api("GET", "/api/shells"));
            break;
        case "runtimes":
            process.stdout.write(await api("GET", "/api/runtimes"));
            break;
        default:
            process.stderr.write("Usage: taskflow-cli system <info|shells|runtimes>\n");
            process.exit(1);
    }
}

async function handleSettings(args: string[]): Promise<void> {
    const subcmd = args[0] ?? "";
    switch (subcmd) {
        case "get":
            process.stdout.write(await api("GET", "/api/settings"));
            break;
        default:
            process.stderr.write("Usage: taskflow-cli settings <get>\n");
            process.exit(1);
    }
}

// --- Main dispatch ---

async function main(): Promise<void> {
    if (rawArgs.some((a) => a === "--help" || a === "-h")) {
        process.stdout.write(await api("GET", "/api/cli-help"));
        return;
    }
    await adoptSessionOwner();
    switch (cmd) {
        case "task":
            await handleTask(rest);
            break;
        case "attr":
            await handleAttr(rest);
            break;
        case "log":
            await handleLog(rest);
            break;
        case "browser":
            await handleBrowser(rest);
            break;
        case "sim":
            await handleSim(rest);
            break;
        case "action":
            await handleAction(rest);
            break;
        case "artifact":
            await handleArtifact(rest);
            break;
        case "flow":
            await handleFlow(rest);
            break;
        case "notify":
            await handleNotify(rest);
            break;
        case "project":
            await handleProject(rest);
            break;
        case "schedule":
            await handleSchedule(rest);
            break;
        case "agent":
            await handleAgent(rest);
            break;
        case "session":
            await handleSession(rest);
            break;
        case "system":
            await handleSystem(rest);
            break;
        case "settings":
            await handleSettings(rest);
            break;
        case "app-name":
            process.stdout.write(await api("GET", "/api/app-name"));
            break;
        case "help":
        case "--help":
        case "-h":
            process.stdout.write(await api("GET", "/api/cli-help"));
            break;
        default:
            if (cmd !== "") {
                process.stderr.write(`Error: unknown command "${cmd}"\n\n`);
            }
            process.stderr.write(await api("GET", "/api/cli-help"));
            process.exit(1);
    }
}

main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Error: ${message}\n`);
    process.exit(1);
});
