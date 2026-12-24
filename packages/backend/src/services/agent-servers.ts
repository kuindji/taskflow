import type { ProcessLaunch } from "./darwin-process-table";
import type { ProcessRow } from "./process-stopper";
import { AGENT_CLI_COMMANDS } from "./runtime-detector";
import { OPTIONS_WITH_VALUE, plainArguments } from "./server-label";

interface SessionMark {
    sessionId: string;
    taskId?: string;
    projectId?: string;
}

interface AgentJob {
    pid: number;
    startedSec: number;
    argv: string[];
    mark: SessionMark;
}

interface FoundServer extends AgentJob {
    ports: number[];
    /** What Stop ends: the server, or the highest launcher that has no other child. */
    stop: { pid: number; startedSec: number };
}

interface ServerCommand {
    sessionId: string;
    /** The command's own process; with its start second it identifies the command. */
    rootPid: number;
    rootStartedSec: number;
    /** One listening process of it. */
    serverPid: number;
}

interface ProcessNode {
    pid: number;
    pgid: number;
    startedSec: number;
    argv: string[];
    /** The program's name and its plain arguments. */
    words: string[];
    /** Whether the environment could be read; Apple's own binaries hide it. */
    showsEnv: boolean;
    parent?: ProcessNode;
    children: ProcessNode[];
    mark?: SessionMark;
    /** The running agent this process is, or runs below. */
    agent?: ProcessNode;
}

interface AgentJobs {
    /**
     * The processes `lsof` is asked about: every marked one except agent CLIs, their groups and
     * their helpers. Browsers, apps and daemons are in it, and `findServers` leaves them out of
     * the list.
     */
    candidates: AgentJob[];
    nodes: ReadonlyMap<number, ProcessNode>;
}

/** Kimi titles itself "kimi-code". */
const AGENT_CLIS = new Set([...Object.values(AGENT_CLI_COMMANDS), "kimi-code"]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"]);
const OUTPUT_FILTERS = new Set(["tee", "cat", "tail", "head", "grep", "ugrep", "sed", "awk"]);
/** Package runners and wrappers, which only start what they are given. */
const LAUNCHERS = new Set([
    "npm",
    "pnpm",
    "yarn",
    "npx",
    "bunx",
    "env",
    "dotenv",
    "cross-env",
    "caffeinate",
    "nodemon",
    "turbo",
    "concurrently",
    "tsx",
]);
const RUN_LAUNCHERS = new Set(["uv", "poetry", "go", "cargo"]);
const SERVER_SUBCOMMANDS = new Set([
    "dev",
    "serve",
    "server",
    "start",
    "preview",
    "watch",
    "runserver",
    "storybook",
]);
/** Work whatever their arguments say: in `pytest server` the word names tests, not a command. */
const TEST_RUNNERS = new Set([
    "pytest",
    "py.test",
    "unittest",
    "nose2",
    "tox",
    "behave",
    "jest",
    "jest-cli",
    "vitest",
    "mocha",
    "ava",
    "tap",
    "playwright",
    "cypress",
    "karma",
    "testcafe",
    "wdio",
    "rspec",
    "phpunit",
]);
const DAEMON_CLASSES = [
    "org.gradle.launcher.daemon.bootstrap.GradleDaemon",
    "org.jetbrains.kotlin.daemon.KotlinCompileDaemon",
];

function readMark(env: string[]): SessionMark | undefined {
    const read = (name: string) =>
        env.find((entry) => entry.startsWith(`${name}=`))?.slice(name.length + 1) || undefined;
    const sessionId = read("TASKFLOW_SESSION_ID");
    if (!sessionId) return undefined;
    const taskId = read("TASKFLOW_TASK_ID");
    const projectId = read("TASKFLOW_PROJECT_ID");
    return { sessionId, ...(taskId ? { taskId } : {}), ...(projectId ? { projectId } : {}) };
}

/** The processes above, nearest first. The table can hold a loop when a pid was reused. */
function ancestors(node: ProcessNode): ProcessNode[] {
    const above = new Set<ProcessNode>();
    for (let next = node.parent; next && next !== node && !above.has(next); next = next.parent) {
        above.add(next);
    }
    return [...above];
}

function descendants(node: ProcessNode): ProcessNode[] {
    const below = new Set<ProcessNode>([node]);
    for (const next of below) for (const child of next.children) below.add(child);
    below.delete(node);
    return [...below];
}

const programOf = (node: ProcessNode) => (node.words[0] ?? "").replace(/\.[cm]?js$/, "");

function isAgentCli(node: ProcessNode): boolean {
    if (AGENT_CLIS.has(programOf(node).toLowerCase())) return true;
    // Run from its package folder it goes by the package's name.
    const script = /\/node_modules\/.*\/([^/]+?)(?:\.[cm]?js)?$/.exec(node.argv[1] ?? "");
    return script !== null && AGENT_CLIS.has(script[1]);
}

const isFile = (argument: string) => argument.includes("/") || /\.\w+$/.test(argument);

/** The first plain argument after the program, or after the script file it runs. */
function subcommandOf(node: ProcessNode): string | undefined {
    const [program = "", ...rest] = node.words;
    if (rest[0] === "-m") return rest[2];
    if (/^(?:node|ruby|python)[\d.]*$/.test(program)) return rest[1];
    if (program !== "bun" && program !== "deno") return rest[0];
    const args = rest[0] === "run" ? rest.slice(1) : rest;
    return args[0] && isFile(args[0]) ? args[1] : args[0];
}

/** Whether the shell was given its command as text, as in `zsh -lc`, and not a script file. */
function runsCommandText(argv: string[]): boolean {
    for (let index = 1; index < argv.length; index += 1) {
        const argument = argv[index];
        if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(argument)) return true;
        if (!/^[-+]/.test(argument)) return false;
        // `-o pipefail`
        if (/^[-+][a-z]*o$/i.test(argument)) index += 1;
    }
    return false;
}

const isCommandShell = (node: ProcessNode) =>
    SHELLS.has(programOf(node)) && runsCommandText(node.argv);

/** Whether a process does nothing itself but start the one below it. */
function isLauncher(node: ProcessNode): boolean {
    if (isAgentCli(node)) return false;
    const program = programOf(node);
    if (SHELLS.has(program)) return isCommandShell(node);
    if (LAUNCHERS.has(program)) return true;
    const [, first, second] = node.words;
    if (TEST_RUNNERS.has(first === "-m" ? (second ?? "") : program)) return false;
    if (RUN_LAUNCHERS.has(program) && first === "run") return true;
    if (program === "bun") {
        if (first === "x") return true;
        if (first === "run" && second && !isFile(second)) return true;
    }
    if (program === "node" && watchesScript(node.argv)) return true;
    return SERVER_SUBCOMMANDS.has(subcommandOf(node) ?? "");
}

/** `node --watch server.js`, where the option belongs to Node and not to the script. */
function watchesScript(argv: string[]): boolean {
    for (let index = 1; index < argv.length; index += 1) {
        const argument = argv[index];
        if (!argument.startsWith("-")) return false;
        if (/^--watch(?:-path)?(?:=|$)/.test(argument)) return true;
        if (OPTIONS_WITH_VALUE.has(argument)) index += 1;
    }
    return false;
}

/** An output filter, also below the shell that was forked for its part of a pipeline. */
function isOutputFilter(node: ProcessNode): boolean {
    if (OUTPUT_FILTERS.has(programOf(node))) return true;
    // zsh leaves "_" for arguments in the fork that runs a function, as Claude's `grep` is.
    if (programOf(node) !== "_" && !isCommandShell(node)) return false;
    const below = descendants(node);
    return (
        below.length > 0 &&
        below.every(
            (child) =>
                OUTPUT_FILTERS.has(programOf(child)) ||
                programOf(child) === "_" ||
                isCommandShell(child),
        ) &&
        below.some((child) => OUTPUT_FILTERS.has(programOf(child)))
    );
}

/** Browsers an agent drives, apps and shared daemons: they listen, but nobody's work runs there. */
function isListed(node: ProcessNode): boolean {
    const [path = "", ...args] = node.argv;
    if (args.some((argument) => argument.startsWith("--remote-debugging-port"))) return false;
    if (/^\/Applications\/.+\.app\//.test(path) && !path.includes(".app/Contents/Developer/")) {
        return false;
    }
    const program = programOf(node);
    if (program === "adb" || program === "watchman") return false;
    if (args.some((argument) => /\/agent-device\/.*daemon\.[cm]?js$/.test(argument))) return false;
    if (args.some((argument) => DAEMON_CLASSES.some((name) => argument.startsWith(name)))) {
        return false;
    }
    return !(program === "opencode" && args.includes("--service"));
}

/** Whether a process belongs to a running agent itself, rather than being something it started. */
function isPartOfAgent(node: ProcessNode, agentGroups: ReadonlySet<number>): boolean {
    if (agentGroups.has(node.pgid)) return true;
    if (!node.agent) return false;
    if (isAgentCli(node)) {
        const isHelper = node.parent !== undefined && isAgentCli(node.parent);
        return isHelper || !SERVER_SUBCOMMANDS.has(subcommandOf(node) ?? "");
    }
    // A nested agent's MCP servers: like any agent, it gives its commands groups of their own.
    return ancestors(node).some((above) => above.pgid === node.pgid && isAgentCli(above));
}

/**
 * The mark of the nearest process that has one: Apple's own binaries hide their environment, and
 * tools such as Turborepo clear it. What an agent itself starts without it is an MCP server.
 */
function inheritedMark(node: ProcessNode): SessionMark | undefined {
    for (const one of [node, ...ancestors(node)]) {
        if (one.mark) return one.mark;
        const { parent } = one;
        if (one.showsEnv && parent && (parent === one.agent || isAgentCli(parent))) return;
    }
}

function buildTree(
    rows: ProcessRow[],
    launch: (pid: number) => ProcessLaunch | null,
    backendPid: number,
): Map<number, ProcessNode> {
    const nodes = new Map<number, ProcessNode>();
    for (const { pid, pgid, startedSec } of rows) {
        // Without a start time a reused pid couldn't be told apart.
        if (startedSec === undefined) continue;
        const { argv, env } = launch(pid) ?? { argv: [], env: [] };
        const mark = readMark(env);
        nodes.set(pid, {
            pid,
            pgid: pgid ?? pid,
            startedSec,
            argv,
            words: plainArguments(argv),
            showsEnv: env.length > 0,
            children: [],
            ...(mark ? { mark } : {}),
        });
    }
    for (const { pid, ppid } of rows) {
        const node = nodes.get(pid);
        // An agent has no parent here: what is above the backend isn't its own.
        const parent = ppid === backendPid || ppid <= 1 ? undefined : nodes.get(ppid);
        if (!node || !parent) continue;
        node.parent = parent;
        parent.children.push(node);
    }
    for (const { pid, ppid } of rows) {
        const agent = ppid === backendPid ? nodes.get(pid) : undefined;
        if (!agent) continue;
        for (const node of [agent, ...descendants(agent)]) node.agent = agent;
    }
    for (const node of nodes.values()) {
        const mark = inheritedMark(node);
        if (mark) node.mark = mark;
    }
    return nodes;
}

function findAgentJobs(
    rows: ProcessRow[],
    launch: (pid: number) => ProcessLaunch | null,
    backendPid: number,
): AgentJobs {
    const nodes = buildTree(rows, launch, backendPid);
    const agentGroups = new Set<number>();
    for (const node of nodes.values()) if (node.agent === node) agentGroups.add(node.pgid);
    const candidates: AgentJob[] = [];
    for (const node of nodes.values()) {
        const { pid, startedSec, argv, mark } = node;
        // An agent of another Taskflow can have started this backend.
        if (pid === backendPid || !mark || isPartOfAgent(node, agentGroups)) continue;
        candidates.push({ pid, startedSec, argv, mark });
    }
    return { candidates, nodes };
}

/** The process nearest the agent that left the agent's group, when the agent started it itself. */
function commandRootOf(node: ProcessNode): ProcessNode | undefined {
    const { agent } = node;
    if (!agent) return undefined;
    const root = [node, ...ancestors(node)].filter((one) => one.pgid !== agent.pgid).at(-1);
    const starter = root?.parent;
    // Installed with npm, an agent is a script that starts the real program.
    const isAgent =
        starter === agent ||
        (starter?.parent === agent &&
            isAgentCli(starter) &&
            programOf(starter) === programOf(agent));
    return isAgent ? root : undefined;
}

/**
 * Whether a command only keeps its servers running. Anything unclear is work. `nodes` also gives
 * the processes that lost their parent and are still in the command's group.
 */
function onlyServes(
    root: ProcessNode,
    nodes: Iterable<ProcessNode>,
    listening: ReadonlySet<ProcessNode>,
): boolean {
    const command = new Set([root, ...descendants(root)]);
    for (const node of nodes) if (node.pgid === root.pgid) command.add(node);
    return [...command].every((node) => {
        if (ancestors(node).some((above) => listening.has(above))) return true;
        if (isAgentCli(node)) return false;
        if (listening.has(node) || isOutputFilter(node)) return true;
        return isLauncher(node) && descendants(node).some((below) => listening.has(below));
    });
}

/** The highest launcher that runs nothing but this server, below the agent's own shell. */
function stopTargetOf(server: ProcessNode): ProcessNode {
    const root = commandRootOf(server);
    let target = server;
    for (const above of ancestors(server)) {
        const isAgentShell =
            isCommandShell(above) &&
            (above === root || (above.parent !== undefined && isAgentCli(above.parent)));
        const isEligible =
            above.mark?.sessionId === server.mark?.sessionId &&
            above.children.length === 1 &&
            above.pgid !== server.agent?.pgid &&
            isLauncher(above) &&
            !isAgentShell;
        if (!isEligible) break;
        target = above;
    }
    return target;
}

/** Judges one snapshot. The settle times are the scanner's. */
function findServers(
    { candidates, nodes }: AgentJobs,
    ports: ReadonlyMap<number, number[]>,
): { servers: FoundServer[]; serverCommands: ServerCommand[] } {
    const listening = new Set<ProcessNode>();
    for (const { pid } of candidates) {
        const node = nodes.get(pid);
        if (node && ports.get(pid)?.length) listening.add(node);
    }

    // A listening process and those below it are one server.
    const portsByServer = new Map<ProcessNode, Set<number>>();
    for (const node of listening) {
        if (!isListed(node)) continue;
        const server =
            ancestors(node)
                .filter(
                    (above) =>
                        listening.has(above) &&
                        isListed(above) &&
                        above.mark?.sessionId === node.mark?.sessionId,
                )
                .at(-1) ?? node;
        const held = portsByServer.get(server) ?? new Set();
        for (const port of ports.get(node.pid) ?? []) held.add(port);
        portsByServer.set(server, held);
    }
    const servers: FoundServer[] = [];
    for (const [server, held] of portsByServer) {
        const { pid, startedSec, argv, mark } = server;
        if (!mark) continue;
        const stop = stopTargetOf(server);
        servers.push({
            pid,
            startedSec,
            argv,
            mark,
            ports: [...held].sort((a, b) => a - b),
            stop: { pid: stop.pid, startedSec: stop.startedSec },
        });
    }

    const commands = new Map<ProcessNode, ServerCommand>();
    for (const node of listening) {
        const sessionId = node.mark?.sessionId;
        const root = commandRootOf(node);
        if (!sessionId || !root || commands.has(root)) continue;
        if (
            node.agent?.mark?.sessionId !== sessionId ||
            !onlyServes(root, nodes.values(), listening)
        )
            continue;
        commands.set(root, {
            sessionId,
            rootPid: root.pid,
            rootStartedSec: root.startedSec,
            serverPid: node.pid,
        });
    }
    return { servers, serverCommands: [...commands.values()] };
}

export { findAgentJobs, findServers };
export type { FoundServer, SessionMark };
