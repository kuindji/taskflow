# Section 1: Reading and judging processes

New code only. Nothing uses it until Section 3, so its exports are used by tests at first.

### Task 1: Read a process's arguments and environment

**Files:**
- Modify: `backend/src/services/darwin-process-table.ts`
- Test: `backend/tests/services/darwin-process-table.test.ts` (create)

**Interfaces:**
- Produces, on `DarwinProcessTable`: `launch(pid: number): ProcessLaunch | null`
- Produces: `interface ProcessLaunch { argv: string[]; env: string[] }` (exported type; `env` holds `NAME=value` strings, empty when macOS hides it)

- [ ] **Step 1: Write the failing tests** (`describe.if(process.platform === "darwin")`)
  - `reads arguments and environment`: spawn `[process.execPath, "-e", "setInterval(() => {}, 1000)", "two words"]` with env `{ TASKFLOW_SESSION_ID: "s-1", EMPTY: "" }`; expect `argv.at(-1)` to be `"two words"`, `env` to contain `"TASKFLOW_SESSION_ID=s-1"`.
  - `an assignment in the arguments is not environment`: pass `"TASKFLOW_SESSION_ID=fake"` as an argument with no such variable; expect no `env` entry to start with `TASKFLOW_SESSION_ID=`.
  - `Apple's shells show arguments and no environment`: spawn `["/bin/sh", "-c", "sleep 30; true"]`; expect `argv[0]` to be `"/bin/sh"` and `env` to equal `[]`.
  - `null for a pid that has exited`.
  - Kill each child in `finally`.
- [ ] **Step 2:** Run `cd backend && bun test tests/services/darwin-process-table.test.ts`. Expected: FAIL, `launch` is not a function.
- [ ] **Step 3: Implement.** `sysctl` with `[CTL_KERN = 1, KERN_PROCARGS2 = 49, pid]` into one reused 1 MiB buffer. Layout: int32 argc, executable path, NUL padding, `argc` NUL-ended arguments, then the environment. A non-zero return gives `null`. Drop empty strings from `env`; keep them in `argv`.
- [ ] **Step 4:** Run the test again. Expected: PASS.
- [ ] **Step 5:** Commit `feat(servers): read a process's arguments and environment on macOS`.

### Task 2: Read listening ports and folders

**Files:**
- Create: `backend/src/services/listening-ports.ts`
- Modify: `backend/src/services/process-stopper.ts` (export `runCommand` and `CommandRunner`)
- Test: `backend/tests/services/listening-ports.test.ts`

**Interfaces:**
- Produces: `readListeningPorts(pids: number[], run?: CommandRunner): Promise<Map<number, number[]>>` (ports unique, ascending)
- Produces: `readWorkingDirs(pids: number[], run?: CommandRunner): Promise<Map<number, string>>`

- [ ] **Step 1: Write the failing tests** with a fake runner. Each fake output also holds a control record (`p1\nf3\nn*:1` or `p1\nfcwd\nn/`), with `controlPid` 1:
  - Output `p78631\nf20\nn*:8086\nf21\nn[::1]:8086\nf22\nn127.0.0.1:9000\n` gives `78631 → [8086, 9000]`.
  - `lsof` returns 1 both when a pid has no match and on an error, so the backend's own pid is always asked about too, as a control: it listens itself. Exit code 0 or 1 with a record for the control pid is a result, and that record is left out unless it was asked for. Output without the control record rejects, whatever the exit code.
  - Any other exit code rejects. A runner that rejects makes it reject.
  - No pids: empty map, and the runner is not called.
  - `readWorkingDirs`: `p5\nfcwd\nn/Users/me/my app\n` gives `5 → "/Users/me/my app"`.
  - The control pid is the last parameter of both functions, `controlPid = process.pid`.
  - On macOS, one real check: a `Bun.serve({ port: 0 })` in this process is found under `process.pid`.
- [ ] **Step 2:** Run it. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** Command: `["/bin/sh", "-c", 'ulimit -n 256 2>/dev/null; exec /usr/sbin/lsof "$@"', "lsof", "-nP", "-a", "-p", pids.join(","), "-iTCP", "-sTCP:LISTEN", "-Fpn"]`; for folders `-d cwd -Fpn` in place of the TCP options. The `ulimit` keeps `lsof` from closing every possible descriptor, which is slow when the limit is high.
- [ ] **Step 4:** Run it. Expected: PASS. Also run `bun test tests/services/process-stopper.test.ts`.
- [ ] **Step 5:** Commit `feat(servers): read listening ports and folders`.

### Task 3: Name a server from its arguments

**Files:**
- Create: `backend/src/services/server-label.ts`
- Test: `backend/tests/services/server-label.test.ts`

**Interfaces:**
- Produces: `describeCommand(argv: string[], cwd: string | undefined): string`
- Produces: `plainArguments(argv: string[]): string[]`: the program's base name (interpreter replaced as in `describeCommand`) and its leading plain arguments; Task 4 judges launchers with it
- Produces: `describeFolder(cwd: string, roots: string[], home: string): string | undefined`

- [ ] **Step 1: Write the failing tests** (table):

| argv | cwd | result |
|---|---|---|
| `node /p/node_modules/.bin/expo start --port 8086` | `/p` | `expo start` |
| `node /p/node_modules/vite/bin/vite.js --host` | `/p` | `vite` |
| `node /p/node_modules/@scope/tool/dist/cli.js serve` | `/p` | `@scope/tool serve` |
| `/Users/me/.bun/bin/bun run src/index.ts` | `/p` | `bun run src/index.ts` |
| `/x/python3 -I /p/tools/debug_sink.py` | `/p` | `python3 tools/debug_sink.py` |
| `python3 -m http.server 8000` | `/p` | `python3 -m http.server 8000` |
| `node --require ./hook.js server.js` | `/p` | `node server.js` |
| `node /other/place/server.js` | `/p` | `node server.js` |
| `/x/tool --api-key sk-secret serve` | `/p` | `tool` |
| `["npm run dev","","",""]` (npm's title) | `/p` | `npm run dev` |
| `["tool --key sk-1 https://u:p@h.example/x"]` | `/p` | `tool` |
| `node /opt/bin/pnpm run web` | `/p` | `pnpm run web` |
| `bun run --filter web dev` | `/p` | `bun run dev` |
| `bun run --cwd packages/web dev` | `/p` | `bun run dev` |
| `next-server (v15.1.0)` (one argument) | `/p` | `next-server (v15.1.0)` |
| `/x/opencode.exe serve --stdio --port 0` | `/p` | `opencode serve` |
| `/x/pgweb postgres://user:pass@db.local/app` | `/p` | `pgweb postgres://db.local` |
| `npx mcp-remote https://h.example/mcp?token=abc` | `/p` | `npx mcp-remote https://h.example` |
| `[]` or `[""]` | `/p` | `Unknown command` |

  Also: a result over 60 characters is cut to 59 plus `…`; `KEY=value` arguments and anything after them are left out. `describeFolder("/p/apps/journal", ["/p"], "/Users/me")` is `apps/journal`; the root itself is `undefined`; the longest matching root wins; `/pp` is not inside `/p`; `/Users/me/x` outside the roots is `~/x`.
- [ ] **Step 2:** Run it. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** Some programs replace their arguments with one title: when every argument after the first is empty or missing and the first has a space but doesn't start with `/`, split it into words first. A script in a folder named `bin` gives its file name as the program. Interpreters: `node`, `bun`, `deno`, `ruby`, `python` with an optional version. Interpreter options are skipped; `-r`, `--require`, `--import`, `--loader`, `--env-file`, `-C`, `--cwd`, `--filter` and `-W` also skip their value, before and after `run`. `-m` of Python is kept with its module.
- [ ] **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5:** Commit `feat(servers): name a server from its command`.

### Task 4: Find servers and server commands

**Files:**
- Create: `backend/src/services/agent-servers.ts`
- Test: `backend/tests/services/agent-servers.test.ts`

**Interfaces:**
- Consumes: `ProcessRow` from `process-stopper`, `ProcessLaunch` from Task 1
- Produces:

```ts
interface SessionMark { sessionId: string; taskId?: string; projectId?: string }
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
/**
 * `candidates` are the processes `lsof` is asked about: every marked one except agent CLIs, their
 * groups and their helpers. Browsers, apps and daemons are in it, and `findServers` leaves them out
 * of the list.
 */
function findAgentJobs(rows: ProcessRow[], launch: (pid: number) => ProcessLaunch | null, backendPid: number): AgentJobs;
interface ServerCommand {
    sessionId: string;
    /** The command's own process; with its start second it identifies the command. */
    rootPid: number;
    rootStartedSec: number;
    /** One listening process of it. */
    serverPid: number;
}
/** Judges one snapshot. The settle times are the scanner's (Section 3). */
function findServers(
    jobs: AgentJobs,
    ports: ReadonlyMap<number, number[]>,
): { servers: FoundServer[]; serverCommands: ServerCommand[] };
```

  `AgentJobs` is `{ candidates: AgentJob[] }` plus whatever tree data `findServers` needs; callers use `candidates` only.

**Rules the signatures leave open:**
- Walk up from a process by `ppid` until `backendPid`, a missing parent, or pid 1. If the walk reaches `backendPid`, the element below it is the **agent**, and its `pgid` is the agent's group.
- The **command root** is the element nearest the agent whose `pgid` isn't the agent's group. No agent above: no command root.
- A server command needs a command root whose parent is the agent itself and an agent with the same session ID as the server.
- Launchers, output filters and what makes a command work: as listed in the spec, "What a chat waits for". A bare `bun run src/x.ts` or `node x.js` is not a launcher; `bun run <name>` is one when `<name>` has no `/` and no file extension.
- "Left out" has two meanings. Agent CLIs, their group and their helpers are neither listed nor counted as listening. Automated browsers, `/Applications` apps and daemons aren't listed but do count as listening when a command is judged.
- `stop`: climb from the server while the parent belongs to the same session, is a launcher, has exactly one child, is neither the command root nor in the agent's group, and isn't itself the child of an agent CLI (that is a nested agent's shell).

- [ ] **Step 1: Write the failing tests.** `zsh` and `sh` below stand for `/bin/zsh -c …` and `/bin/sh -c …`. One helper builds rows and launches from a short table (`pid ppid pgid argv session`). Backend is pid 10; agent `claude` is 20 (group 20, session `s1`). Cases, each its own test:
  1. *Metro through zsh:* `30 zsh` (group 30, empty env) → `31 bun run start` → `32 node expo` (port 8086). One server, pid 32, `stop.pid` 31, one server command: `s1`, root 30, server 32.
  2. *Hidden environment:* `30 zsh` → `31 /usr/bin/python3` with an empty env, listening. Belongs to `s1`.
  3. *An empty environment under an unmarked parent* belongs to nobody.
  4. *Left over:* a marked process with ppid 1, listening. Listed, no server command.
  5. *Test script with a helper:* `30 zsh` → `31 bash` → `32 python3` (listening) and `33 godot`. Server listed, `serverCommands` empty, `stop.pid` 32.
  6. *Pipe into tee:* `30 zsh` → `31 bun` (listening) and `32 tee`. One server command. The same with `33 tsc` added: none.
  7. *MCP server:* child of 20 in group 20, listening. Left out. A left-over one with ppid 1: listed.
  8. *Agent helper:* agent `opencode acp` with a child `opencode.exe serve --stdio` in its own group, listening. Left out. The same pair left over (`opencode acp` has ppid 1): listed.
  9. *Left out by name:* `--remote-debugging-port=9222`, `/Applications/Docker.app/Contents/MacOS/Docker Desktop`, `adb`, `watchman`, `node …/agent-device/dist/src/internal/daemon.js`, a Java process with `org.gradle.launcher.daemon.bootstrap.GradleDaemon` or `org.jetbrains.kotlin.daemon.KotlinCompileDaemon`, `opencode serve --service`. But `/Applications/Xcode.app/Contents/Developer/…/python3` is kept.
  10. *Listening parent and child:* one server, pid of the parent, ports of both.
  11. *Two servers under one launcher:* `31 turbo` → `32`, `33`, both listening. Two servers, each `stop.pid` its own, and `s1` has one server command.
  12. *Test runner:* `30 zsh -c` → `31 node …/.bin/playwright test` → `32 node server.js` (listening), nothing else. Server listed, no server command, `stop.pid` 32. The same with `31 bun test`, `31 bun test server` and `31 bash run-tests.sh`.
  13. *Next.js:* `30 zsh -c` → `31 npm run dev` (as npm's one-string title) → `32 sh -c next dev` → `33 node …/.bin/next dev` → `34 next-server (v15.1.0)` (listening). One server command, `stop.pid` 31.
  14. *Nested agent:* `30 zsh -c` → `31 claude -p` → `32 zsh -c` → `33 node server.js` (listening). Server listed, no server command, `stop.pid` 33. And `30 zsh -c` → `31 opencode run` → `32 opencode.exe serve` (listening): nothing listed, no server command.
  15. *Automated browser:* `30 zsh -c` → `31 chrome --remote-debugging-port=9222` (listening) → `32 chrome helper`. The browser is in `candidates`, isn't listed, and gives one server command.
  16. *Nested Taskflow:* a server with session `s2` below agent `s1` is listed for `s2` and gives no server command.
  17. *A loop in the parent links* (`31 → 32 → 31`) ends.
  18. *Launchers as they really look:* one server command each for `node /opt/bin/pnpm run web`, `bun run --filter web dev`, `node --watch srv.js` → `node srv.js`, `/bin/zsh -lc …`, and `bun run dev` beside `ugrep`.
  19. *A chat inside a dev app:* `31 taskflow-backend` (listening) → `32 claude`. One server command.
- [ ] **Step 2:** Run it. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** Before adding the list of agent CLI names, look for one in `runtime-detector` or `@taskflow/shared` and reuse it.
- [ ] **Step 4:** Run it, then `bun run typecheck` and `bun run lint` from the repo root. Expected: PASS.
- [ ] **Step 5:** Commit `feat(servers): find agents' servers in the process table`.
