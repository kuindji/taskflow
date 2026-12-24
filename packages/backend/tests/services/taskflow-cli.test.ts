import { afterEach, describe, expect, it } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "fs/promises";
import { existsSync } from "fs";
import { join, delimiter } from "path";
import { tmpdir } from "os";
import { spawnSync } from "child_process";
import { ensureCliScript } from "../../src/services/internal-agent-skill";

const tempDirs: string[] = [];

afterEach(async () => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir) await rm(dir, { recursive: true, force: true });
    }
});

interface CapturedRequest {
    method: string;
    url: string;
    data: string;
}

async function setupCliHarness(): Promise<{
    cliPath: string;
    captureFile: string;
    ownerCaptureFile: string;
    env: NodeJS.ProcessEnv;
}> {
    const tempDir = await mkdtemp(join(tmpdir(), "taskflow-cli-test-"));
    tempDirs.push(tempDir);

    const cliDir = join(tempDir, "cli");
    const fakeBinDir = join(tempDir, "fake-bin");
    const captureFile = join(tempDir, "curl-request.txt");
    const ownerCaptureFile = join(tempDir, "owner-requests.txt");

    await ensureCliScript(cliDir);
    await mkdir(fakeBinDir, { recursive: true });
    await writeFile(
        join(fakeBinDir, "curl"),
        `#!/bin/sh
set -e
method="GET"
url=""
data=""
write_status=""
headers=""
printf 'ARGV=%s\\n' "$*" >> "$CAPTURE_FILE"
while [ $# -gt 0 ]; do
  case "$1" in
    -K)
      if [ "$2" = "-" ]; then
        while IFS= read -r config_line; do
          header=$(printf '%s' "$config_line" | sed -n 's/^header = "\\(.*\\)"$/\\1/p')
          if [ -n "$header" ]; then headers="$headers$header|"; fi
        done
      fi
      shift 2
      ;;
    -X)
      method="$2"
      shift 2
      ;;
    -d)
      data="$2"
      shift 2
      ;;
    -H)
      headers="$headers$2|"
      shift 2
      ;;
    -w)
      write_status=1
      shift 2
      ;;
    -s|-f|-sf|-sSf)
      shift
      ;;
    *)
      url="$1"
      shift
      ;;
  esac
done
case "$url" in
  */owner)
    printf '%s\\n' "$url" >> "$OWNER_CAPTURE_FILE"
    if [ -z "$OWNER_RESPONSE" ]; then exit 22; fi
    printf '%s' "$OWNER_RESPONSE"
    exit 0
    ;;
esac
{
  printf 'METHOD=%s\\n' "$method"
  printf 'URL=%s\\n' "$url"
  printf 'DATA=%s\\n' "$data"
  printf 'HEADERS=%s\\n' "$headers"
} >> "$CAPTURE_FILE"
printf '%s' "$CURL_RESPONSE"
if [ -n "$write_status" ]; then printf '\\n%s' "\${CURL_STATUS:-200}"; fi
`,
        "utf8",
    );
    await chmod(join(fakeBinDir, "curl"), 0o755);

    return {
        cliPath: join(cliDir, "taskflow-cli"),
        captureFile,
        ownerCaptureFile,
        env: {
            ...process.env,
            PATH: `${fakeBinDir}${delimiter}${process.env.PATH ?? ""}`,
            CAPTURE_FILE: captureFile,
            OWNER_CAPTURE_FILE: ownerCaptureFile,
            OWNER_RESPONSE: "",
            CURL_STATUS: "200",
            TASKFLOW_API_URL: "http://localhost:1234",
            TASKFLOW_API_TOKEN: "",
            CURL_RESPONSE: "{}",
            TASKFLOW_TASK_ID: "",
            TASKFLOW_PROJECT_ID: "",
            TASKFLOW_FLOW_ID: "",
            TASKFLOW_ACTION_ENTRY_ID: "",
            TASKFLOW_SESSION_ID: "",
        },
    };
}

function runCli(
    cliPath: string,
    args: string[],
    env: NodeJS.ProcessEnv,
): ReturnType<typeof spawnSync> {
    return spawnSync(cliPath, args, {
        env,
        encoding: "utf8",
    });
}

async function readCapturedRequest(captureFile: string): Promise<CapturedRequest> {
    const raw = await readFile(captureFile, "utf8");
    const entries = new Map<string, string>();
    for (const line of raw.trim().split("\n")) {
        const index = line.indexOf("=");
        entries.set(line.slice(0, index), line.slice(index + 1));
    }
    return {
        method: entries.get("METHOD") ?? "",
        url: entries.get("URL") ?? "",
        data: entries.get("DATA") ?? "",
    };
}

async function readCapturedHeaders(captureFile: string): Promise<string[]> {
    const raw = await readFile(captureFile, "utf8");
    const line = raw.split("\n").find((entry) => entry.startsWith("HEADERS=")) ?? "HEADERS=";
    return line.slice("HEADERS=".length).split("|").filter(Boolean);
}

async function captured(captureFile: string): Promise<boolean> {
    return readFile(captureFile, "utf8").then(
        (raw) => /^METHOD=/m.test(raw),
        () => false,
    );
}

describe("taskflow-cli", () => {
    it("routes task reads through the current task context", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        const result = runCli(cliPath, ["task"], {
            ...env,
            TASKFLOW_TASK_ID: "task-1",
            CURL_RESPONSE: '{"id":"task-1"}',
        });

        expect(result.status).toBe(0);
        expect(result.stdout).toBe('{"id":"task-1"}');
        const fileStat = await stat(captureFile);
        expect(fileStat).toBeTruthy();

        expect(await readCapturedRequest(captureFile)).toEqual({
            method: "GET",
            url: "http://localhost:1234/api/tasks/task-1",
            data: "",
        });
    });

    it("creates tasks with explicit project scope and optional fields", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        const result = runCli(
            cliPath,
            [
                "--project-id",
                "project-1",
                "task",
                "create",
                "Investigate flaky build",
                "--title",
                "Flaky build",
                "--worktree",
                "--init",
                "bun test",
            ],
            env,
        );

        expect(result.status).toBe(0);

        const request = await readCapturedRequest(captureFile);
        expect(request.method).toBe("POST");
        expect(request.url).toBe("http://localhost:1234/api/projects/project-1/tasks");
        expect(JSON.parse(request.data)).toEqual({
            description: "Investigate flaky build",
            title: "Flaky build",
            worktree: true,
            initCommand: "bun test",
        });
    });

    it("posts task logs with session and commit metadata", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        const result = runCli(cliPath, ["log", "commit", "Created fix", "--hash", "abc123"], {
            ...env,
            TASKFLOW_TASK_ID: "task-1",
            TASKFLOW_SESSION_ID: "session-1",
        });

        expect(result.status).toBe(0);

        const request = await readCapturedRequest(captureFile);
        expect(request.method).toBe("POST");
        expect(request.url).toBe("http://localhost:1234/api/tasks/task-1/log");
        expect(JSON.parse(request.data)).toEqual({
            type: "commit",
            message: "Created fix",
            sessionId: "session-1",
            meta: { hash: "abc123" },
        });
    });

    it("browser open posts url and label to /api/browser/tabs with context headers", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        const response = '{"tab":{"id":"b1"},"endpoint":"http://localhost:1234/cdp/b1"}';
        const result = runCli(
            cliPath,
            ["browser", "open", "https://example.com/docs", "--label", 'Docs "guide"'],
            {
                ...env,
                TASKFLOW_TASK_ID: "task-1",
                TASKFLOW_PROJECT_ID: "project-1",
                TASKFLOW_SESSION_ID: "session-1",
                CURL_RESPONSE: response,
            },
        );
        expect(result.status).toBe(0);
        expect(result.stdout.toString().trim()).toBe(response);
        expect(await readCapturedRequest(captureFile)).toEqual({
            method: "POST",
            url: "http://localhost:1234/api/browser/tabs",
            data: JSON.stringify({ url: "https://example.com/docs", label: 'Docs "guide"' }),
        });
        const headers = await readCapturedHeaders(captureFile);
        expect(headers).toContain("X-Taskflow-Task-Id: task-1");
        expect(headers).toContain("X-Taskflow-Project-Id: project-1");
        expect(headers).toContain("X-Taskflow-Session-Id: session-1");
    });

    for (const scope of ["project", "master"]) {
        it(`browser open --${scope} sends scope ${scope}`, async () => {
            const { cliPath, captureFile, env } = await setupCliHarness();
            const result = runCli(
                cliPath,
                ["browser", "open", "https://example.com", `--${scope}`],
                { ...env, TASKFLOW_TASK_ID: "task-1", TASKFLOW_PROJECT_ID: "project-1" },
            );
            expect(result.status).toBe(0);
            const request = await readCapturedRequest(captureFile);
            expect(request.method).toBe("POST");
            expect(request.url).toBe("http://localhost:1234/api/browser/tabs");
            expect(JSON.parse(request.data)).toEqual({ url: "https://example.com", scope });
        });
    }

    it("browser <url> (old form) posts like open", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        const result = runCli(
            cliPath,
            ["browser", "https://example.com", "--label", "Docs", "--project"],
            { ...env, TASKFLOW_PROJECT_ID: "project-1" },
        );
        expect(result.status).toBe(0);
        const request = await readCapturedRequest(captureFile);
        expect(request.method).toBe("POST");
        expect(request.url).toBe("http://localhost:1234/api/browser/tabs");
        expect(JSON.parse(request.data)).toEqual({
            url: "https://example.com",
            label: "Docs",
            scope: "project",
        });
    });

    for (const [name, args, method, path] of [
        ["browser list GETs /api/browser/tabs", ["browser", "list"], "GET", "/api/browser/tabs"],
        [
            "browser list --project adds ?scope=project",
            ["browser", "list", "--project"],
            "GET",
            "/api/browser/tabs?scope=project",
        ],
        [
            "browser list --master adds ?scope=master",
            ["browser", "list", "--master"],
            "GET",
            "/api/browser/tabs?scope=master",
        ],
        [
            "browser close <id> sends DELETE to /api/browser/tabs/<id>",
            ["browser", "close", "b1"],
            "DELETE",
            "/api/browser/tabs/b1",
        ],
    ] as const) {
        it(name, async () => {
            const { cliPath, captureFile, env } = await setupCliHarness();
            const result = runCli(cliPath, [...args], {
                ...env,
                TASKFLOW_TASK_ID: "task-1",
                TASKFLOW_PROJECT_ID: "project-1",
                CURL_RESPONSE: '{"success":true}',
            });
            expect(result.status).toBe(0);
            expect(result.stdout.toString().trim()).toBe('{"success":true}');
            expect(await readCapturedRequest(captureFile)).toEqual({
                method,
                url: `http://localhost:1234${path}`,
                data: "",
            });
            const headers = await readCapturedHeaders(captureFile);
            expect(headers).toContain("X-Taskflow-Task-Id: task-1");
            expect(headers).toContain("X-Taskflow-Project-Id: project-1");
        });
    }

    for (const [name, args] of [
        ["browser with no args prints usage and exits 1", ["browser"]],
        ["browser open without URL prints usage and exits 1", ["browser", "open"]],
        ["browser close without id prints usage and exits 1", ["browser", "close"]],
        [
            "browser open --label without text prints usage and exits 1",
            ["browser", "open", "https://example.com", "--label"],
        ],
    ] as const) {
        it(name, async () => {
            const { cliPath, captureFile, env } = await setupCliHarness();
            const result = runCli(cliPath, [...args], { ...env, TASKFLOW_TASK_ID: "task-1" });
            expect(result.status).toBe(1);
            expect(result.stderr).toContain(
                "Usage: taskflow-cli browser open <url> [--label <label>] [--project|--master] | list [--project|--master] | close <tabId>",
            );
            expect(await captured(captureFile)).toBe(false);
        });
    }

    it("browser open on a 503 exits 1 and the output carries the exact unavailable message", async () => {
        const { cliPath, env } = await setupCliHarness();
        const message =
            "Browser not available on this machine: the Taskflow desktop app must be running here";
        const result = runCli(cliPath, ["browser", "open", "https://example.com"], {
            ...env,
            TASKFLOW_TASK_ID: "task-1",
            CURL_STATUS: "503",
            CURL_RESPONSE: JSON.stringify({ error: message }),
        });
        expect(result.status).toBe(1);
        expect(result.stdout.toString().trim()).toBe(JSON.stringify({ error: message }));
        expect(result.stderr).toContain(
            "Error: POST http://localhost:1234/api/browser/tabs returned 503",
        );
    });

    it("sends session input with joined message parts and raw mode", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        const result = runCli(
            cliPath,
            ["session", "input", "session-1", "hello", "from", "cli", "--raw"],
            env,
        );

        expect(result.status).toBe(0);

        const request = await readCapturedRequest(captureFile);
        expect(request.method).toBe("POST");
        expect(request.url).toBe("http://localhost:1234/api/sessions/session-1/input");
        expect(JSON.parse(request.data)).toEqual({
            data: "hello from cli",
            raw: true,
        });
    });

    it("sends raw control keys and trailing newlines as valid JSON", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        for (const data of ["\u0003", "\u001b[A", "y\n", "\u0007tab\tcr\r"]) {
            const result = runCli(cliPath, ["session", "input", "session-1", data, "--raw"], env);
            expect(result.status).toBe(0);
            expect(JSON.parse((await readCapturedRequest(captureFile)).data)).toEqual({
                data,
                raw: true,
            });
        }
    });

    it("reads one flow or action through its own route", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        const flow = '{"id":"f1","actions":[{"id":"e1","actionId":"a1"}],"name":"Ship"}';
        const flowResult = runCli(cliPath, ["flow", "get", "f1"], { ...env, CURL_RESPONSE: flow });
        expect(flowResult.status).toBe(0);
        expect(JSON.parse(String(flowResult.stdout))).toEqual(JSON.parse(flow));
        expect(await readCapturedRequest(captureFile)).toEqual({
            method: "GET",
            url: "http://localhost:1234/api/flows/f1",
            data: "",
        });

        const actionResult = runCli(cliPath, ["action", "get", "a1"], env);
        expect(actionResult.status).toBe(0);
        expect(await readCapturedRequest(captureFile)).toEqual({
            method: "GET",
            url: "http://localhost:1234/api/flow-actions/a1",
            data: "",
        });
    });

    it("fails flow get for an unknown id", async () => {
        const { cliPath, env } = await setupCliHarness();
        const result = runCli(cliPath, ["flow", "get", "nope"], {
            ...env,
            CURL_STATUS: "404",
            CURL_RESPONSE: '{"error":"Flow not found: nope"}',
        });
        expect(result.status).toBe(1);
        expect(result.stderr).toContain("returned 404");
    });

    it("patches only the changed action fields, text verbatim", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        const prompt = 'Build & test src/main.ts with "quotes", {braces} and \\ back';
        const result = runCli(
            cliPath,
            ["action", "update", "a1", "--prompt", prompt, "--name", "Build", "--no-standalone"],
            env,
        );
        expect(result.status).toBe(0);
        const request = await readCapturedRequest(captureFile);
        expect(request.method).toBe("PATCH");
        expect(request.url).toBe("http://localhost:1234/api/flow-actions/a1");
        expect(JSON.parse(request.data)).toEqual({ prompt, name: "Build", standalone: false });
        // One request: no list fetch to merge into.
        expect((await readFile(captureFile, "utf8")).match(/^METHOD=/gm)).toHaveLength(1);
    });

    it("patches a flow's name and description", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        const result = runCli(
            cliPath,
            ["flow", "update", "f1", "--name", "A & B", "--description", "x/y"],
            env,
        );
        expect(result.status).toBe(0);
        const request = await readCapturedRequest(captureFile);
        expect(request.method).toBe("PATCH");
        expect(request.url).toBe("http://localhost:1234/api/flows/f1");
        expect(JSON.parse(request.data)).toEqual({ name: "A & B", description: "x/y" });
    });

    it("moves a project by position, before or after another", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        const cases: Array<[string[], unknown]> = [
            [["--to", "2"], { to: 2 }],
            [["--to", "007"], { to: 7 }],
            [["--before", "p2"], { before: "p2" }],
            [["--after", "p3"], { after: "p3" }],
        ];
        for (const [flags, body] of cases) {
            const result = runCli(cliPath, ["project", "move", "p1", ...flags], env);
            expect(result.status).toBe(0);
            const request = await readCapturedRequest(captureFile);
            expect(request.method).toBe("POST");
            expect(request.url).toBe("http://localhost:1234/api/projects/p1/move");
            expect(JSON.parse(request.data)).toEqual(body);
        }
    });

    it("refuses project move without a valid target, before any request", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        for (const args of [["p1"], ["p1", "--to", "two"], ["p1", "--to"], []]) {
            const result = runCli(cliPath, ["project", "move", ...args], env);
            expect(result.status).toBe(1);
        }
        expect(await captured(captureFile)).toBe(false);
    });

    it("sends relative project paths joined to the caller's directory", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        const cwd = await mkdtemp(join(tmpdir(), "taskflow-cli-cwd-"));
        tempDirs.push(cwd);
        const run = (args: string[]) => spawnSync(cliPath, args, { env, cwd, encoding: "utf8" });
        const base = await realpath(cwd);

        expect(run(["project", "add", ".", "--name", "Here"]).status).toBe(0);
        expect(JSON.parse((await readCapturedRequest(captureFile)).data)).toEqual({
            path: `${base}/.`,
            name: "Here",
        });
        expect(run(["project", "update", "p1", "--path", "sub"]).status).toBe(0);
        expect(JSON.parse((await readCapturedRequest(captureFile)).data)).toEqual({
            path: `${base}/sub`,
        });
        expect(run(["project", "add", "/abs/repo"]).status).toBe(0);
        expect(JSON.parse((await readCapturedRequest(captureFile)).data)).toEqual({
            path: "/abs/repo",
        });
    });

    it("keeps a multiline flow input value under its key", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        const result = runCli(
            cliPath,
            [
                "flow",
                "start",
                "f1",
                "--input",
                "instructions=first line\nsecond=line",
                "--input",
                "=orphan",
            ],
            { ...env, TASKFLOW_TASK_ID: "t1" },
        );

        expect(result.status).toBe(0);
        expect(JSON.parse((await readCapturedRequest(captureFile)).data)).toEqual({
            taskId: "t1",
            flowId: "f1",
            inputValues: { instructions: "first line\nsecond=line" },
        });
    });

    it("maps Claude's legacy dangerous flag to the canonical bypass permission mode", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        const result = runCli(
            cliPath,
            ["agent", "run", "claude", "--dangerously-skip-permissions", "--effort", "ultracode"],
            { ...env, TASKFLOW_PROJECT_ID: "project-1" },
        );

        expect(result.status).toBe(0);
        const request = await readCapturedRequest(captureFile);
        expect(JSON.parse(request.data)).toMatchObject({
            projectId: "project-1",
            type: "claude",
            agentOptions: {
                type: "claude",
                permissionMode: "bypassPermissions",
                effort: "ultracode",
            },
        });
    });

    it("lets an explicit Claude permission mode override the legacy dangerous alias", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        const result = runCli(
            cliPath,
            [
                "agent",
                "run",
                "claude",
                "--dangerously-skip-permissions",
                "--permission-mode",
                "manual",
            ],
            { ...env, TASKFLOW_PROJECT_ID: "project-1" },
        );

        expect(result.status).toBe(0);
        const request = await readCapturedRequest(captureFile);
        const body = JSON.parse(request.data) as {
            agentOptions: { permissionMode?: unknown };
        };
        expect(body.agentOptions.permissionMode).toBe("manual");
    });

    it("passes --account into Claude and Codex agent options", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        const result = runCli(cliPath, ["agent", "run", "codex", "--account", "work"], {
            ...env,
            TASKFLOW_PROJECT_ID: "project-1",
        });
        expect(result.status).toBe(0);
        const request = await readCapturedRequest(captureFile);
        expect(JSON.parse(request.data)).toMatchObject({
            agentOptions: { type: "codex", account: "work" },
        });
    });

    it("passes --account to the default agent when no agent is named", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        const result = runCli(cliPath, ["agent", "run", "--account", "work"], {
            ...env,
            TASKFLOW_PROJECT_ID: "project-1",
        });
        expect(result.status).toBe(0);
        const request = await readCapturedRequest(captureFile);
        expect(JSON.parse(request.data)).toMatchObject({ agentOptions: { account: "work" } });
    });

    it("ignores --account for agents without accounts", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        runCli(cliPath, ["agent", "run", "pi", "--account", "work"], {
            ...env,
            TASKFLOW_PROJECT_ID: "project-1",
        });
        const request = await readCapturedRequest(captureFile);
        const body = JSON.parse(request.data) as {
            agentOptions?: { account?: unknown };
        };
        expect(body.agentOptions?.account).toBeUndefined();
    });

    it("maps project account flags, with inherit clearing", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        const result = runCli(
            cliPath,
            ["project", "update", "p1", "--claude-account", "work", "--codex-account", "inherit"],
            env,
        );
        expect(result.status).toBe(0);
        const request = await readCapturedRequest(captureFile);
        expect(request.method).toBe("PATCH");
        expect(JSON.parse(request.data)).toEqual({
            agentAccounts: { claude: "work", codex: null },
        });
    });

    it("ends the whole flow from a flow action", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        const result = runCli(cliPath, ["flow", "complete"], {
            ...env,
            TASKFLOW_TASK_ID: "task-1",
            TASKFLOW_FLOW_ID: "flow-1",
            TASKFLOW_SESSION_ID: "session-1",
        });

        expect(result.status).toBe(0);
        const request = await readCapturedRequest(captureFile);
        expect(request.method).toBe("POST");
        expect(request.url).toBe("http://localhost:1234/api/flow/complete");
        expect(JSON.parse(request.data)).toEqual({
            taskId: "task-1",
            flowId: "flow-1",
            sessionId: "session-1",
        });
    });

    it("names the master owner from a master-workspace flow session", async () => {
        const masterEnv = {
            TASKFLOW_FLOW_ID: "flow-1",
            TASKFLOW_ACTION_ENTRY_ID: "entry-1",
            TASKFLOW_SESSION_ID: "session-1",
        };
        const cases: { args: string[]; method: string; url: string; data?: object }[] = [
            {
                args: ["action", "complete"],
                method: "POST",
                url: "http://localhost:1234/api/flow/action-complete",
                data: { master: true, flowId: "flow-1", sessionId: "session-1" },
            },
            {
                args: ["flow", "complete"],
                method: "POST",
                url: "http://localhost:1234/api/flow/complete",
                data: { master: true, flowId: "flow-1", sessionId: "session-1" },
            },
            {
                args: ["artifact", "save", "summary", "--text", "done"],
                method: "POST",
                url: "http://localhost:1234/api/flow/artifact",
                data: {
                    master: true,
                    flowId: "flow-1",
                    actionEntryId: "entry-1",
                    sessionId: "session-1",
                    type: "summary",
                    text: "done",
                },
            },
            {
                args: ["artifact", "list"],
                method: "GET",
                url: "http://localhost:1234/api/flow/artifact/__master__/flow-1",
            },
            {
                args: ["flow", "input"],
                method: "GET",
                url: "http://localhost:1234/api/flow/input/__master__/flow-1",
            },
            {
                args: ["flow", "status"],
                method: "GET",
                url: "http://localhost:1234/api/flow-runs/__master__",
            },
            {
                args: ["flow", "status", "flow-1"],
                method: "GET",
                url: "http://localhost:1234/api/flow-runs/__master__/flow-1",
            },
            ...["stop", "pause", "resume", "skip"].map((cmd) => ({
                args: ["flow", cmd, "flow-1"],
                method: "POST",
                url: `http://localhost:1234/api/flows/__master__/flow-1/${cmd}`,
            })),
            {
                args: ["flow", "jump", "flow-1", "2"],
                method: "POST",
                url: "http://localhost:1234/api/flows/__master__/flow-1/jump",
                data: { actionIndex: 2 },
            },
        ];
        for (const c of cases) {
            const { cliPath, captureFile, env } = await setupCliHarness();
            const result = runCli(cliPath, c.args, { ...env, ...masterEnv });

            expect(result.status).toBe(0);
            const request = await readCapturedRequest(captureFile);
            expect(request.method).toBe(c.method);
            expect(request.url).toBe(c.url);
            if (c.data) expect(JSON.parse(request.data)).toEqual(c.data);
        }
    });

    it("encodes the artifact label as one path segment on get", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        const result = runCli(cliPath, ["artifact", "get", "code review#2/é"], {
            ...env,
            TASKFLOW_TASK_ID: "task-1",
            TASKFLOW_FLOW_ID: "flow-1",
        });

        expect(result.status).toBe(0);
        const prefix = "http://localhost:1234/api/flow/artifact/task-1/flow-1/";
        const { url } = await readCapturedRequest(captureFile);
        expect(url.startsWith(prefix)).toBe(true);
        const segment = url.slice(prefix.length);
        expect(segment).not.toMatch(/[ #/?]/);
        expect(decodeURIComponent(segment)).toBe("code review#2/é");
    });

    it("saves a relative artifact path as an absolute one", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        const cwd = await mkdtemp(join(tmpdir(), "taskflow-cli-cwd-"));
        tempDirs.push(cwd);
        const result = spawnSync(cliPath, ["artifact", "save", "plan", "--path", "docs/plan.md"], {
            env: {
                ...env,
                TASKFLOW_TASK_ID: "task-1",
                TASKFLOW_FLOW_ID: "flow-1",
                TASKFLOW_ACTION_ENTRY_ID: "entry-1",
                TASKFLOW_SESSION_ID: "session-1",
            },
            cwd,
            encoding: "utf8",
        });

        expect(result.status).toBe(0);
        const body = JSON.parse((await readCapturedRequest(captureFile)).data) as {
            path: string;
        };
        expect(body.path).toBe(join(await realpath(cwd), "docs/plan.md"));
    });

    it("refuses flow complete outside a flow action", async () => {
        const { cliPath, env } = await setupCliHarness();
        const result = runCli(cliPath, ["flow", "complete"], {
            ...env,
            TASKFLOW_TASK_ID: "task-1",
        });

        expect(result.status).toBe(1);
        expect(result.stderr).toContain("TASKFLOW_FLOW_ID is not set");
    });

    it("refuses flow complete when the session id is missing", async () => {
        const { cliPath, env } = await setupCliHarness();
        const result = runCli(cliPath, ["flow", "complete"], {
            ...env,
            TASKFLOW_TASK_ID: "task-1",
            TASKFLOW_FLOW_ID: "flow-1",
        });

        expect(result.status).toBe(1);
        expect(result.stderr).toContain("TASKFLOW_SESSION_ID is not set");
    });

    it("sets loop on flow create", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();

        // Include --action so the payload is a flow a real backend would accept —
        // flow-store.ts:13 rejects a definition with no actions.
        const result = runCli(
            cliPath,
            ["flow", "create", "--name", "Looper", "--action", "action-1", "--loop"],
            { ...env, TASKFLOW_PROJECT_ID: "project-1" },
        );

        expect(result.status).toBe(0);
        const body = JSON.parse((await readCapturedRequest(captureFile)).data) as {
            loop?: unknown;
        };
        expect(body.loop).toBe(true);
    });

    it("omits loop from flow create when neither flag is given", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        const result = runCli(
            cliPath,
            ["flow", "create", "--name", "Plain", "--action", "action-1"],
            {
                ...env,
                TASKFLOW_PROJECT_ID: "project-1",
            },
        );

        expect(result.status).toBe(0);
        expect(JSON.parse((await readCapturedRequest(captureFile)).data)).not.toHaveProperty(
            "loop",
        );
    });

    it("sets loop false on flow create with --no-loop", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        const result = runCli(
            cliPath,
            ["flow", "create", "--name", "Plain", "--action", "action-1", "--no-loop"],
            { ...env, TASKFLOW_PROJECT_ID: "project-1" },
        );

        expect(result.status).toBe(0);
        const body = JSON.parse((await readCapturedRequest(captureFile)).data) as {
            loop?: unknown;
        };
        expect(body.loop).toBe(false);
    });

    it("rejects --loop and --no-loop together", async () => {
        const { cliPath, env } = await setupCliHarness();
        const result = runCli(
            cliPath,
            ["flow", "create", "--name", "X", "--action", "action-1", "--loop", "--no-loop"],
            env,
        );

        expect(result.status).toBe(1);
        expect(result.stderr).toContain("mutually exclusive");
    });

    it("rejects --no-loop and --loop together regardless of order", async () => {
        const { cliPath, env } = await setupCliHarness();
        const result = runCli(
            cliPath,
            ["flow", "create", "--name", "X", "--action", "action-1", "--no-loop", "--loop"],
            env,
        );

        expect(result.status).toBe(1);
        expect(result.stderr).toContain("mutually exclusive");
    });

    it("fails before issuing requests when task scope is missing", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        const result = runCli(cliPath, ["task"], env);

        expect(result.status).toBe(1);
        expect(result.stderr).toContain("TASKFLOW_TASK_ID is not set");
        let threw = false;
        try {
            await stat(captureFile);
        } catch {
            threw = true;
        }
        expect(threw).toBe(true);
    });
    it("acts on the session's current owner instead of the stale env task", async () => {
        const { cliPath, captureFile, ownerCaptureFile, env } = await setupCliHarness();
        const result = runCli(cliPath, ["task"], {
            ...env,
            TASKFLOW_TASK_ID: "old-task",
            TASKFLOW_PROJECT_ID: "p1",
            TASKFLOW_SESSION_ID: "s1",
            OWNER_RESPONSE: '{"taskId":"new-task","projectId":"p1"}',
        });

        expect(result.status).toBe(0);
        expect(await readFile(ownerCaptureFile, "utf8")).toBe(
            "http://localhost:1234/api/sessions/s1/owner\n",
        );
        expect((await readCapturedRequest(captureFile)).url).toBe(
            "http://localhost:1234/api/tasks/new-task",
        );
    });

    it("drops the env task when the session moved to project level", async () => {
        const { cliPath, env } = await setupCliHarness();
        const result = runCli(cliPath, ["log", "info", "hello"], {
            ...env,
            TASKFLOW_TASK_ID: "old-task",
            TASKFLOW_PROJECT_ID: "p1",
            TASKFLOW_SESSION_ID: "s1",
            OWNER_RESPONSE: '{"projectId":"p2"}',
        });

        // `log` is task-only: with the stale task id dropped it must refuse
        // rather than write to the task the session left.
        expect(result.status).toBe(1);
        expect(String(result.stderr)).toContain("TASKFLOW_TASK_ID is not set");
    });

    it("keeps the env owner when the lookup fails", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        const result = runCli(cliPath, ["task"], {
            ...env,
            TASKFLOW_TASK_ID: "task-1",
            TASKFLOW_SESSION_ID: "s1",
        });

        expect(result.status).toBe(0);
        expect((await readCapturedRequest(captureFile)).url).toBe(
            "http://localhost:1234/api/tasks/task-1",
        );
    });

    it("keeps the env owner when the lookup names no owner", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        const result = runCli(cliPath, ["task"], {
            ...env,
            TASKFLOW_TASK_ID: "task-1",
            TASKFLOW_SESSION_ID: "s1",
            OWNER_RESPONSE: "{}",
        });

        expect(result.status).toBe(0);
        expect((await readCapturedRequest(captureFile)).url).toBe(
            "http://localhost:1234/api/tasks/task-1",
        );
    });

    it("skips the lookup when the caller names the task", async () => {
        const { cliPath, captureFile, ownerCaptureFile, env } = await setupCliHarness();
        const result = runCli(cliPath, ["--task", "explicit", "task"], {
            ...env,
            TASKFLOW_SESSION_ID: "s1",
            OWNER_RESPONSE: '{"taskId":"other"}',
        });

        expect(result.status).toBe(0);
        expect(
            await stat(ownerCaptureFile).then(
                () => true,
                () => false,
            ),
        ).toBe(false);
        expect((await readCapturedRequest(captureFile)).url).toBe(
            "http://localhost:1234/api/tasks/explicit",
        );
    });

    it("moves the caller's own session to a task, project or master", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        const cases: Array<[string[], string]> = [
            [["--task", "t2"], '{"taskId":"t2"}'],
            [["--project", "p2"], '{"projectId":"p2"}'],
            [["--master"], '{"master":true}'],
        ];
        for (const [flags, body] of cases) {
            const result = runCli(cliPath, ["session", "move", ...flags], {
                ...env,
                TASKFLOW_SESSION_ID: "s1",
                CURL_RESPONSE: '{"success":true}',
            });
            expect(result.status).toBe(0);
            expect(await readCapturedRequest(captureFile)).toEqual({
                method: "POST",
                url: "http://localhost:1234/api/sessions/s1/move",
                data: body,
            });
        }
    });

    it("moves another session with --session", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        const result = runCli(cliPath, ["session", "move", "--task", "t2", "--session", "s9"], {
            ...env,
            CURL_RESPONSE: '{"success":true}',
        });

        expect(result.status).toBe(0);
        expect((await readCapturedRequest(captureFile)).url).toBe(
            "http://localhost:1234/api/sessions/s9/move",
        );
    });

    it("rejects zero or several move targets", async () => {
        const { cliPath, env } = await setupCliHarness();
        const none = runCli(cliPath, ["session", "move"], { ...env, TASKFLOW_SESSION_ID: "s1" });
        const two = runCli(cliPath, ["session", "move", "--task", "t", "--master"], {
            ...env,
            TASKFLOW_SESSION_ID: "s1",
        });
        const repeated = runCli(cliPath, ["session", "move", "--task", "t", "--task", "u"], {
            ...env,
            TASKFLOW_SESSION_ID: "s1",
        });
        const stray = runCli(cliPath, ["session", "move", "t2"], {
            ...env,
            TASKFLOW_SESSION_ID: "s1",
        });

        expect(none.status).toBe(1);
        expect(two.status).toBe(1);
        expect(repeated.status).toBe(1);
        expect(stray.status).toBe(1);
        expect(String(two.stderr)).toContain("Usage: taskflow-cli session move");
    });

    it("prints the backend's refusal and exits non-zero", async () => {
        const { cliPath, env } = await setupCliHarness();
        const result = runCli(cliPath, ["session", "move", "--task", "t2"], {
            ...env,
            TASKFLOW_SESSION_ID: "s1",
            CURL_RESPONSE: '{"error":"Flow sessions cannot be moved"}',
            CURL_STATUS: "400",
        });

        expect(result.status).toBe(1);
        expect(String(result.stdout)).toContain("Flow sessions cannot be moved");
    });
    describe("agent run", () => {
        const owner = { TASKFLOW_PROJECT_ID: "p1", TASKFLOW_TASK_ID: "t1" };

        async function runAgent(args: string[], extraEnv: NodeJS.ProcessEnv = {}) {
            const { cliPath, captureFile, env } = await setupCliHarness();
            const result = runCli(cliPath, ["agent", "run", ...args], {
                ...env,
                ...owner,
                ...extraEnv,
            });
            return { result, captureFile };
        }

        it("prints a notice about a coming restart", async () => {
            const reply = '{"sessionId":"s2","notice":"Taskflow is about to restart."}';
            const { result } = await runAgent(["claude"], { CURL_RESPONSE: reply });
            expect(String(result.stdout)).toContain(reply);
        });

        it("names the session it runs in, also for an action", async () => {
            const { captureFile } = await runAgent(["claude"], { TASKFLOW_SESSION_ID: "s1" });
            expect(await readCapturedHeaders(captureFile)).toContain("X-Taskflow-Session-Id: s1");

            const harness = await setupCliHarness();
            const args = ["action", "run", "a1", "--prompt", "go", "--label", "Review"];
            const result = runCli(harness.cliPath, args, {
                ...harness.env,
                ...owner,
                TASKFLOW_SESSION_ID: "s1",
                CURL_RESPONSE: '{"sessionId":"s2"}',
            });
            expect(result.status).toBe(0);
            expect(String(result.stdout)).toContain('{"sessionId":"s2"}');
            const request = await readCapturedRequest(harness.captureFile);
            expect(request.method).toBe("POST");
            expect(request.url).toBe("http://localhost:1234/api/flow-actions/a1/run");
            expect(JSON.parse(request.data)).toEqual({
                taskId: "t1",
                prompt: "go",
                label: "Review",
            });
            expect(await readCapturedHeaders(harness.captureFile)).toContain(
                "X-Taskflow-Session-Id: s1",
            );
        });

        it("starts on the caller's own task by default", async () => {
            const { result, captureFile } = await runAgent(["claude", "--prompt", "go"]);

            expect(result.status).toBe(0);
            const request = await readCapturedRequest(captureFile);
            expect(request.url).toBe("http://localhost:1234/api/sessions");
            expect(JSON.parse(request.data)).toMatchObject({
                projectId: "p1",
                taskId: "t1",
                type: "claude",
                prompt: "go",
            });
        });

        it("sends only the task for an explicit --task so its project is resolved", async () => {
            const { result, captureFile } = await runAgent(["--task", "t9"]);

            expect(result.status).toBe(0);
            expect(JSON.parse((await readCapturedRequest(captureFile)).data)).toEqual({
                taskId: "t9",
            });
        });

        it("starts a project-level session for --project, ignoring the caller's task", async () => {
            const { result, captureFile } = await runAgent(["--project", "p2"]);

            expect(result.status).toBe(0);
            expect(JSON.parse((await readCapturedRequest(captureFile)).data)).toEqual({
                projectId: "p2",
            });
        });

        it("sends both for --task with --project", async () => {
            const { result, captureFile } = await runAgent(["--task", "t9", "--project", "p2"]);

            expect(result.status).toBe(0);
            expect(JSON.parse((await readCapturedRequest(captureFile)).data)).toEqual({
                taskId: "t9",
                projectId: "p2",
            });
        });

        it("works without TASKFLOW_PROJECT_ID when a target is given", async () => {
            const { result } = await runAgent(["--project", "p2"], {
                TASKFLOW_PROJECT_ID: "",
                TASKFLOW_TASK_ID: "",
            });

            expect(result.status).toBe(0);
        });

        it("sends --session-mode apart from Antigravity's own --mode", async () => {
            const { result, captureFile } = await runAgent([
                "antigravity",
                "--session-mode",
                "sdk",
                "--mode",
                "plan",
            ]);

            expect(result.status).toBe(0);
            expect(JSON.parse((await readCapturedRequest(captureFile)).data)).toMatchObject({
                mode: "sdk",
                agentOptions: { mode: "plan" },
            });
        });

        it("rejects a missing, empty or unknown --session-mode", async () => {
            for (const args of [
                ["claude", "--session-mode"],
                ["claude", "--session-mode", ""],
                ["claude", "--session-mode", "chat"],
            ]) {
                const { result, captureFile } = await runAgent(args);
                expect(result.status).toBe(1);
                expect(String(result.stderr)).toContain('--session-mode must be "cli" or "sdk"');
                expect(existsSync(captureFile)).toBe(false);
            }
        });

        it("rejects an unknown flag instead of starting without it", async () => {
            const { result, captureFile } = await runAgent(["claude", "--session-mode=sdk"]);
            expect(result.status).toBe(1);
            expect(String(result.stderr)).toContain('unknown flag "--session-mode=sdk"');
            expect(existsSync(captureFile)).toBe(false);
        });

        it("explains a refused list, status and close", async () => {
            const { cliPath, env } = await setupCliHarness();
            for (const args of [
                ["agent", "list"],
                ["session", "status", "s2"],
                ["session", "close", "s2"],
            ]) {
                const result = runCli(cliPath, args, {
                    ...env,
                    CURL_RESPONSE: '{"error":"Not available to SDK sessions"}',
                    CURL_STATUS: "403",
                });
                expect(result.status).toBe(1);
                expect(String(result.stdout)).toContain("Not available to SDK sessions");
                expect(String(result.stderr)).toContain("returned 403");
            }
        });

        it("surfaces the backend refusal", async () => {
            const { result } = await runAgent(["--task", "t9"], {
                CURL_RESPONSE: '{"error":"Task not found: t9"}',
                CURL_STATUS: "404",
            });

            expect(result.status).toBe(1);
            expect(String(result.stdout)).toContain("Task not found: t9");
        });

        it("passes --remote-control for antigravity sessions", async () => {
            const { result, captureFile } = await runAgent([
                "antigravity",
                "--remote-control",
                "--prompt",
                "hi",
            ]);

            expect(result.status).toBe(0);
            expect(JSON.parse((await readCapturedRequest(captureFile)).data)).toMatchObject({
                projectId: "p1",
                taskId: "t1",
                type: "antigravity",
                prompt: "hi",
                agentOptions: {
                    type: "antigravity",
                    remoteControl: true,
                },
            });
        });
    });
    describe("devserver", () => {
        const owner = {
            TASKFLOW_PROJECT_ID: "p1",
            TASKFLOW_TASK_ID: "t1",
            TASKFLOW_SESSION_ID: "s1",
        };

        it("registers a dev server with the caller's owner headers", async () => {
            const { cliPath, captureFile, env } = await setupCliHarness();
            const result = runCli(
                cliPath,
                ["devserver", "add", "--pid", "4821", "--label", "UI dev server :5173"],
                { ...env, ...owner, CURL_RESPONSE: '{"id":"d1"}', CURL_STATUS: "201" },
            );

            expect(result.status).toBe(0);
            expect(String(result.stdout)).toContain('"id":"d1"');
            expect(await readCapturedRequest(captureFile)).toEqual({
                method: "POST",
                url: "http://localhost:1234/api/dev-servers",
                data: '{"pid":4821,"label":"UI dev server :5173"}',
            });
            const headers = await readCapturedHeaders(captureFile);
            expect(headers).toContain("X-Taskflow-Project-Id: p1");
            expect(headers).toContain("X-Taskflow-Task-Id: t1");
            expect(headers).toContain("X-Taskflow-Session-Id: s1");
        });

        it("omits the task header for a project-level session", async () => {
            const { cliPath, captureFile, env } = await setupCliHarness();
            const result = runCli(cliPath, ["devserver", "add", "--pid", "7", "--label", "api"], {
                ...env,
                TASKFLOW_PROJECT_ID: "p1",
            });

            expect(result.status).toBe(0);
            const headers = await readCapturedHeaders(captureFile);
            expect(headers).toContain("X-Taskflow-Project-Id: p1");
            expect(headers.some((h) => h.startsWith("X-Taskflow-Task-Id"))).toBe(false);
        });

        it("strips leading zeros from the pid and escapes the label", async () => {
            const { cliPath, captureFile, env } = await setupCliHarness();
            const result = runCli(
                cliPath,
                ["devserver", "add", "--pid", "007", "--label", 'Say "hi" :3000'],
                { ...env, ...owner },
            );

            expect(result.status).toBe(0);
            expect((await readCapturedRequest(captureFile)).data).toBe(
                '{"pid":7,"label":"Say \\"hi\\" :3000"}',
            );
        });

        it("refuses add without a numeric --pid and a --label, before any request", async () => {
            const { cliPath, captureFile, env } = await setupCliHarness();
            for (const args of [
                ["--label", "x"],
                ["--pid", "1"],
                ["--pid", "abc", "--label", "x"],
                ["--pid", "-5", "--label", "x"],
                ["--pid", "1", "--label", ""],
                ["--pid", "1", "--label", "x", "stray"],
                ["--pid", "1", "--label", "x", "--port", "3000"],
                ["--pid"],
                ["--pid", "1", "--label", "x", "-x"],
                ["--pid", "1", "--label", "x", "--"],
                ["--", "--pid", "1", "--label", "x"],
            ]) {
                const result = runCli(cliPath, ["devserver", "add", ...args], { ...env, ...owner });
                expect(result.status).toBe(1);
                expect(String(result.stderr)).toContain("Usage: taskflow-cli devserver add");
            }
            expect(await captured(captureFile)).toBe(false);
        });

        it("takes `--` as a flag's value, not as end-of-flags", async () => {
            const { cliPath, captureFile, env } = await setupCliHarness();
            const result = runCli(cliPath, ["devserver", "add", "--pid", "1", "--label", "--"], {
                ...env,
                ...owner,
                CURL_RESPONSE: '{"id":"d1"}',
                CURL_STATUS: "201",
            });

            expect(result.status).toBe(0);
            expect((await readCapturedRequest(captureFile)).data).toBe('{"pid":1,"label":"--"}');
        });

        it("refuses add, list and remove without project context", async () => {
            const { cliPath, captureFile, env } = await setupCliHarness();
            for (const args of [
                ["add", "--pid", "1", "--label", "x"],
                ["list"],
                ["remove", "d1"],
                ["remove", "--pid", "1"],
            ]) {
                const result = runCli(cliPath, ["devserver", ...args], env);
                expect(result.status).toBe(1);
                expect(String(result.stderr)).toContain("TASKFLOW_PROJECT_ID is not set");
            }
            expect(await captured(captureFile)).toBe(false);
        });

        it("prints the backend's validation error and exits non-zero", async () => {
            const { cliPath, env } = await setupCliHarness();
            const result = runCli(cliPath, ["devserver", "add", "--pid", "1", "--label", "x"], {
                ...env,
                ...owner,
                CURL_RESPONSE: `{"error":"Field 'label' must be at most 80 characters"}`,
                CURL_STATUS: "400",
            });

            expect(result.status).toBe(1);
            expect(String(result.stdout)).toContain("Field 'label' must be at most 80 characters");
        });

        it("lists the caller's dev servers, or all of them with --all", async () => {
            const { cliPath, captureFile, env } = await setupCliHarness();

            const own = runCli(cliPath, ["devserver", "list"], { ...env, ...owner });
            expect(own.status).toBe(0);
            expect(await readCapturedRequest(captureFile)).toEqual({
                method: "GET",
                url: "http://localhost:1234/api/dev-servers",
                data: "",
            });
            expect(await readCapturedHeaders(captureFile)).toContain("X-Taskflow-Project-Id: p1");

            // --all needs no context at all.
            const all = runCli(cliPath, ["devserver", "list", "--all"], env);
            expect(all.status).toBe(0);
            expect((await readCapturedRequest(captureFile)).url).toBe(
                "http://localhost:1234/api/dev-servers?all=1",
            );

            for (const args of [["--mine"], ["-x"], ["--"]]) {
                const stray = runCli(cliPath, ["devserver", "list", ...args], { ...env, ...owner });
                expect(stray.status).toBe(1);
                expect(String(stray.stderr)).toContain("Usage: taskflow-cli devserver list");
            }
        });

        it("removes by id or by pid", async () => {
            const { cliPath, captureFile, env } = await setupCliHarness();

            const byId = runCli(cliPath, ["devserver", "remove", "d1"], { ...env, ...owner });
            expect(byId.status).toBe(0);
            expect(await readCapturedRequest(captureFile)).toEqual({
                method: "DELETE",
                url: "http://localhost:1234/api/dev-servers/d1",
                data: "",
            });

            const byPid = runCli(cliPath, ["devserver", "remove", "--pid", "04821"], {
                ...env,
                ...owner,
            });
            expect(byPid.status).toBe(0);
            expect((await readCapturedRequest(captureFile)).url).toBe(
                "http://localhost:1234/api/dev-servers?pid=4821",
            );
        });

        it("refuses remove without exactly one of <id> or --pid", async () => {
            const { cliPath, captureFile, env } = await setupCliHarness();
            for (const args of [
                [],
                ["d1", "d2"],
                ["d1", "--pid", "5"],
                ["--pid", "5", "--pid", "6"],
                ["--pid", "x"],
                ["--pid", ""],
                ["--pid"],
                ["--all"],
                ["-x"],
                ["--", "d1"],
                ["d1", "--"],
            ]) {
                const result = runCli(cliPath, ["devserver", "remove", ...args], {
                    ...env,
                    ...owner,
                });
                expect(result.status).toBe(1);
                expect(String(result.stderr)).toContain("Usage: taskflow-cli devserver remove");
            }
            expect(await captured(captureFile)).toBe(false);
        });

        it("prints the backend's 404 for an unknown record", async () => {
            const { cliPath, env } = await setupCliHarness();
            const result = runCli(cliPath, ["devserver", "remove", "nope"], {
                ...env,
                ...owner,
                CURL_RESPONSE: '{"error":"Dev server not found"}',
                CURL_STATUS: "404",
            });

            expect(result.status).toBe(1);
            expect(String(result.stdout)).toContain("Dev server not found");
        });

        it("prints usage for an unknown subcommand", async () => {
            const { cliPath, env } = await setupCliHarness();
            const result = runCli(cliPath, ["devserver", "stop", "d1"], { ...env, ...owner });

            expect(result.status).toBe(1);
            expect(String(result.stderr)).toContain(
                "Usage: taskflow-cli devserver <add|list|remove>",
            );
        });
    });
});

describe("taskflow-cli authentication", () => {
    const token = "T".repeat(43);

    it("every curl call but the hook's goes through tf_curl", async () => {
        const script = await readFile(
            join(import.meta.dir, "../../src/services/taskflow-cli.sh"),
            "utf8",
        );
        const lines = script.split("\n").filter((line) => !/^\s*#/.test(line));
        const curlLines = lines.filter((line) => /(^|[^_a-zA-Z])curl /.test(line));
        expect(curlLines).toHaveLength(3);
        const wrapper = script.match(/tf_curl\(\) \{([\s\S]*?)\n\}/)?.[1] ?? "";
        const [hookCall, ...others] = curlLines;
        for (const line of others) expect(wrapper).toContain(line);
        // Its body takes stdin, so the token comes on another descriptor: not in argv either.
        expect(hookCall).toContain("-K /dev/fd/3");
        const tokenLines = lines.filter((line) => line.includes("Bearer"));
        expect(tokenLines[0]).toStartWith("header = ");
    });

    it("with TASKFLOW_API_TOKEN set, a plain command sends Authorization: Bearer <token>", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        expect(
            runCli(cliPath, ["system", "info"], { ...env, TASKFLOW_API_TOKEN: token }).status,
        ).toBe(0);
        expect(await readCapturedHeaders(captureFile)).toContain(`Authorization: Bearer ${token}`);
    });

    it("the token is read from stdin and never appears in curl's argv", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        expect(
            runCli(cliPath, ["system", "info"], { ...env, TASKFLOW_API_TOKEN: token }).status,
        ).toBe(0);
        const raw = await readFile(captureFile, "utf8");
        const argv = raw.split("\n").filter((line) => line.startsWith("ARGV="));
        expect(argv).toHaveLength(1);
        expect(argv[0]).toContain("-K -");
        expect(argv[0]).not.toContain(token);
        expect(await readCapturedHeaders(captureFile)).toContain(`Authorization: Bearer ${token}`);
    });

    it("api_request calls carry the token too", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        expect(
            runCli(cliPath, ["devserver", "list", "--all"], { ...env, TASKFLOW_API_TOKEN: token })
                .status,
        ).toBe(0);
        expect(await readCapturedHeaders(captureFile)).toContain(`Authorization: Bearer ${token}`);
    });

    it("--help carries the token", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        expect(runCli(cliPath, ["--help"], { ...env, TASKFLOW_API_TOKEN: token }).status).toBe(0);
        expect(await readCapturedHeaders(captureFile)).toContain(`Authorization: Bearer ${token}`);
    });

    it("without TASKFLOW_API_TOKEN no Authorization header is sent and curl gets no -K", async () => {
        const { cliPath, captureFile, env } = await setupCliHarness();
        expect(runCli(cliPath, ["system", "info"], env).status).toBe(0);
        expect(await readCapturedHeaders(captureFile)).toEqual([]);
        const argv = (await readFile(captureFile, "utf8"))
            .split("\n")
            .filter((line) => line.startsWith("ARGV="));
        expect(argv).toHaveLength(1);
        expect(argv[0]).not.toContain("-K");
    });
});

describe("taskflow-cli schedule conditions", () => {
    it("sends the script on create and supports clearing it on update", async () => {
        const { cliPath, env, captureFile } = await setupCliHarness();
        const script = 'test -s "inbox with spaces" && printf "ready"';
        const created = runCli(
            cliPath,
            [
                "schedule",
                "create",
                "--expression",
                "rate(1 minute)",
                "--prompt",
                "Triage",
                "--condition-script",
                script,
            ],
            {
                ...env,
                TASKFLOW_PROJECT_ID: "p1",
            },
        );
        expect(created.status).toBe(0);
        expect(JSON.parse((await readCapturedRequest(captureFile)).data)).toMatchObject({
            conditionScript: script,
        });
        const cleared = runCli(
            cliPath,
            ["schedule", "update", "s1", "--condition-script", ""],
            env,
        );
        expect(cleared.status).toBe(0);
        expect(JSON.parse((await readCapturedRequest(captureFile)).data)).toEqual({
            conditionScript: "",
        });
    });
});

describe("taskflow-cli --mode", () => {
    it.each([
        [["action", "create", "--name", "A", "--prompt", "p"], "default"],
        [["action", "create", "--name", "A", "--prompt", "p", "--mode", "sdk"], "sdk"],
        [
            ["action", "create", "--name", "A", "--prompt", "p", "--session-type", "shell"],
            undefined,
        ],
        [["action", "update", "a1", "--mode", "cli"], "cli"],
        [["action", "update", "a1", "--name", "B"], undefined],
        [["schedule", "create", "--expression", "1h"], "default"],
        [["schedule", "create", "--expression", "1h", "--mode", "sdk"], "sdk"],
        [["schedule", "create", "--expression", "1h", "--agent", "shell"], undefined],
        [["schedule", "update", "s1", "--mode", "default"], "default"],
    ])("%p sends %p", async (args, mode) => {
        const { cliPath, env, captureFile } = await setupCliHarness();
        const result = runCli(cliPath, args, { ...env, TASKFLOW_PROJECT_ID: "p1" });
        expect(result.status).toBe(0);
        const body = JSON.parse((await readCapturedRequest(captureFile)).data) as {
            sessionMode?: string;
        };
        expect(body.sessionMode).toBe(mode);
    });

    it("refuses an unknown mode without a request", async () => {
        const { cliPath, env, captureFile } = await setupCliHarness();
        for (const args of [
            ["action", "create", "--name", "A", "--prompt", "p", "--mode", "chat"],
            ["action", "update", "a1", "--mode", "chat"],
            ["schedule", "create", "--expression", "1h", "--mode", ""],
            ["schedule", "update", "s1", "--mode"],
        ]) {
            const result = runCli(cliPath, args, { ...env, TASKFLOW_PROJECT_ID: "p1" });
            expect(result.status).toBe(1);
            expect(result.stderr).toBe("Error: --mode must be cli, sdk or default\n");
        }
        expect(await captured(captureFile)).toBe(false);
    });
});
