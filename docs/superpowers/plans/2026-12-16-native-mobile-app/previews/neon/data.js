// Realistic Taskflow dataset for interactive iPhone & iPad mockups.

window.TASKFLOW_DATA = {
  agents: [
    { id: "claude", name: "Claude", glyph: "Cl", role: "Anthropic SDK", cls: "agent-claude" },
    { id: "codex", name: "Codex", glyph: "Cx", role: "OpenAI SDK", cls: "agent-codex" },
    { id: "opencode", name: "OpenCode", glyph: "Oc", role: "OpenCode SDK", cls: "agent-opencode" },
    { id: "kimi", name: "Kimi", glyph: "Km", role: "Kimi SDK", cls: "agent-kimi" },
    { id: "antigravity", name: "Antigravity", glyph: "Ag", role: "Antigravity SDK", cls: "agent-antigravity" },
    { id: "pi", name: "Pi", glyph: "Pi", role: "Pi SDK", cls: "agent-pi" }
  ],

  machines: [
    {
      id: "studio-mac",
      name: "studio-mac",
      host: "studio-mac.tail7b42.ts.net",
      os: "macOS 15.3",
      status: "connected",
      latency: "14 ms"
    },
    {
      id: "build-linux",
      name: "build-linux",
      host: "build-linux.tail7b42.ts.net",
      os: "Ubuntu 24.04",
      status: "standby",
      latency: "38 ms"
    }
  ],

  projects: [
    {
      id: "taskflow",
      name: "taskflow",
      path: "~/Projects/taskflow",
      directSessions: [],
      tasks: [
        {
          id: "tsk-11",
          projectId: "taskflow",
          title: "TSK-11 Mobile companion",
          branch: "task/mobile-companion-app-plan",
          worktree: true,
          behind: 2,
          added: 142,
          deleted: 38,
          sessions: [
            {
              id: "sess-claude-11",
              agentId: "claude",
              mode: "sdk",
              status: "waiting",
              waitingReason: "Allow bun test packages/backend",
              askType: "approval",
              updatedAt: "12s ago",
              continuedFromDesktop: true,
              streaming: true,
              turns: [
                {
                  kind: "user",
                  time: "18:31",
                  text: "Wire the WebSocket reconnect loop with jittered exponential backoff, then run the backend transport tests."
                },
                {
                  kind: "assistant",
                  time: "18:32",
                  handoff: true,
                  lead: "I updated the reconnect loop in <code class=\"inline-code\">TransportClient.ts</code> so dropped Tailscale sockets back off from 500 ms up to 30 s with 20% jitter, and reset the counter on a healthy <code class=\"inline-code\">pong</code>.",
                  worklog: {
                    id: "wl-1",
                    expanded: false,
                    summary: "4 steps, 2 files edited, 1 search",
                    duration: "3.8s",
                    steps: [
                      { verb: "Search", cls: "", target: "handleSocketClose in packages/backend/src/ws", result: "3 matches" },
                      { verb: "Read", cls: "", target: "packages/backend/src/ws/TransportClient.ts", result: "184 lines" },
                      { verb: "Edit", cls: "is-edit", target: "packages/backend/src/ws/TransportClient.ts", result: "+42 −14" },
                      { verb: "Run", cls: "is-run", target: "git status -sb", result: "0", output: "## task/mobile-companion-app-plan...origin/main [behind 2]\n M packages/backend/src/ws/TransportClient.ts\n M packages/backend/src/ws/TransportClient.test.ts" }
                    ]
                  },
                  code: {
                    file: "packages/backend/src/ws/TransportClient.ts",
                    lang: "ts",
                    html: `<span class="tok-kw">export function</span> <span class="tok-fn">nextBackoffMs</span>(attempt: <span class="tok-type">number</span>): <span class="tok-type">number</span> {\n  <span class="tok-kw">const</span> base = Math.<span class="tok-fn">min</span>(<span class="tok-num">30_000</span>, <span class="tok-num">500</span> * <span class="tok-num">2</span> ** attempt);\n  <span class="tok-kw">const</span> jitter = base * <span class="tok-num">0.2</span> * (Math.<span class="tok-fn">random</span>() * <span class="tok-num">2</span> - <span class="tok-num">1</span>);\n  <span class="tok-kw">return</span> Math.<span class="tok-fn">round</span>(base + jitter);\n}`
                  },
                  worklog2: {
                    id: "wl-2",
                    expanded: true,
                    summary: "2 steps, 1 command output",
                    duration: "1.9s",
                    steps: [
                      { verb: "Edit", cls: "is-edit", target: "packages/backend/src/ws/TransportClient.test.ts", result: "+28 −4" },
                      {
                        verb: "Run",
                        cls: "is-run",
                        target: "bun test packages/backend/src/ws/TransportClient.test.ts",
                        result: "4 passed",
                        output: `<span class="cmd-pass">✓</span> TransportClient > backs off exponentially up to 30s <span class="cmd-dim">[11.2ms]</span>\n<span class="cmd-pass">✓</span> TransportClient > resets attempt counter on pong <span class="cmd-dim">[3.4ms]</span>\n<span class="cmd-pass">✓</span> TransportClient > queues outgoing frames while offline <span class="cmd-dim">[6.1ms]</span>\n<span class="cmd-pass">✓</span> TransportClient > rejects revoked device token <span class="cmd-dim">[2.8ms]</span>\n\n<span class="cmd-pass">4 pass</span>  <span class="cmd-dim">0 fail  12 expect() calls  [48.0ms]</span>`
                      }
                    ]
                  },
                  streamingTail: "Next I want to run the full backend test suite to verify the pairing middleware handles reconnects cleanly",
                  approval: {
                    id: "appr-1",
                    title: "Allow shell command?",
                    desc: "Claude wants to run the backend package test suite inside this worktree.",
                    command: "bun test packages/backend",
                    cwd: "~/Projects/taskflow/.worktrees/mobile-companion-app-plan",
                    resolved: null
                  },
                  question: {
                    id: "q-1",
                    title: "Reconnect behavior when Tailscale drops",
                    desc: "When the tunnel goes down mid-turn, how should queued user prompts behave?",
                    selected: null,
                    options: [
                      { id: "hold", title: "Hold draft locally and resend on reconnect", detail: "Keep the message visible in the composer until the socket returns." },
                      { id: "fail", title: "Fail immediately with a retry button", detail: "Avoid sending stale prompts if the desktop session already moved on." }
                    ]
                  },
                  plan: {
                    id: "plan-1",
                    title: "Proposed plan: Mobile session handoff",
                    desc: "3 files to change across backend and mobile bridge.",
                    resolved: null,
                    steps: [
                      "Persist monotonic turn sequence IDs in the SQLite session journal so phone reconnects replay only missed deltas.",
                      "Emit a lightweight session-attention event over WebSocket whenever an approval, question, or plan card opens.",
                      "Add a desktop-to-mobile cursor bookmark so switching back to Electron resumes at the latest read turn."
                    ]
                  }
                }
              ]
            },
            {
              id: "sess-codex-11",
              agentId: "codex",
              mode: "sdk",
              status: "working",
              waitingReason: "Editing SessionStream.tsx",
              updatedAt: "Working 1m 24s",
              continuedFromDesktop: false,
              streaming: true,
              turns: [
                {
                  kind: "user",
                  time: "18:24",
                  text: "Audit horizontal overflow on 390pt screens for long branch names and command output blocks."
                },
                {
                  kind: "assistant",
                  time: "18:25",
                  lead: "Scanning the worktree header and markdown code containers. Found two flex rows missing <code class=\"inline-code\">minWidth: 0</code> when branch names exceed 32 characters.",
                  worklog: {
                    id: "wl-codex-1",
                    expanded: true,
                    summary: "3 steps, 2 files read, 1 edit",
                    duration: "2.4s",
                    steps: [
                      { verb: "Read", cls: "", target: "apps/mobile/src/components/WorktreeHeader.tsx", result: "92 lines" },
                      { verb: "Edit", cls: "is-edit", target: "apps/mobile/src/components/WorktreeHeader.tsx", result: "+6 −2" },
                      { verb: "Run", cls: "is-run", target: "bun run typecheck", result: "running…" }
                    ]
                  },
                  streamingTail: "Verifying React Native layout constraints on the command output scroll container now"
                }
              ]
            },
            {
              id: "sess-pi-11",
              agentId: "pi",
              mode: "sdk",
              status: "starting",
              waitingReason: "Starting session in worktree…",
              updatedAt: "Just now",
              continuedFromDesktop: false,
              streaming: false,
              turns: [
                {
                  kind: "assistant",
                  time: "18:43",
                  lead: "Initializing workspace context in <code class=\"inline-code\">task/mobile-companion-app-plan</code>. Reading repository instructions and recent commits…"
                }
              ]
            },
            {
              id: "sess-cli-11",
              agentId: "opencode",
              mode: "cli",
              status: "cli",
              waitingReason: "Running in a terminal on studio-mac",
              updatedAt: "Active 8m",
              machineName: "studio-mac"
            }
          ]
        },
        {
          id: "tsk-fsevents",
          projectId: "taskflow",
          title: "Fix FSEvents hang on wake",
          branch: "fix/fsevents-wake",
          worktree: true,
          behind: 0,
          added: 38,
          deleted: 19,
          sessions: [
            {
              id: "sess-opencode-fs",
              agentId: "opencode",
              mode: "sdk",
              status: "waiting",
              waitingReason: "Question: debounce window after wake?",
              askType: "question",
              updatedAt: "2m ago",
              continuedFromDesktop: true,
              streaming: false,
              turns: [
                {
                  kind: "user",
                  time: "18:10",
                  text: "After macOS wakes from sleep, the worktree watcher stalls and stops reporting git dirty counts. Find why and fix it."
                },
                {
                  kind: "assistant",
                  time: "18:12",
                  handoff: true,
                  lead: "On macOS wake, <code class=\"inline-code\">powerMonitor.on('resume')</code> fires before the stale FSEvents stream emits an error, leaving the watcher handle open but silent. Rebuilding the watcher on resume fixes the hang.",
                  worklog: {
                    id: "wl-fs-1",
                    expanded: false,
                    summary: "5 steps, 3 files read, 1 edit",
                    duration: "5.1s",
                    steps: [
                      { verb: "Search", cls: "", target: "powerMonitor in packages/electron", result: "2 matches" },
                      { verb: "Read", cls: "", target: "packages/backend/src/git/WorktreeWatcher.ts", result: "218 lines" },
                      { verb: "Edit", cls: "is-edit", target: "packages/backend/src/git/WorktreeWatcher.ts", result: "+38 −19" }
                    ]
                  },
                  question: {
                    id: "q-fs",
                    title: "Watcher restart debounce after wake",
                    desc: "Spotlight and git index locks briefly spike on wake. How long should we wait before re-attaching FSEvents?",
                    selected: null,
                    options: [
                      { id: "1500", title: "1.5 seconds (recommended)", detail: "Clears most wake index churn while feeling immediate when you unlock." },
                      { id: "5000", title: "5 seconds", detail: "Safer on heavy monorepos with slow external drives." }
                    ]
                  }
                }
              ]
            }
          ]
        }
      ]
    },
    {
      id: "mailtray",
      name: "mailtray",
      path: "~/Projects/mailtray",
      directSessions: [],
      tasks: [
        {
          id: "tsk-imap",
          projectId: "mailtray",
          title: "IMAP IDLE reconnect backoff",
          branch: "feat/idle-backoff",
          worktree: true,
          behind: 1,
          added: 64,
          deleted: 12,
          sessions: [
            {
              id: "sess-kimi-imap",
              agentId: "kimi",
              mode: "sdk",
              status: "working",
              waitingReason: "Running integration tests",
              updatedAt: "Working 42s",
              continuedFromDesktop: false,
              streaming: true,
              turns: [
                {
                  kind: "user",
                  time: "18:36",
                  text: "Make sure IDLE NOOP keepalives pause while the laptop is offline instead of piling up timers."
                },
                {
                  kind: "assistant",
                  time: "18:37",
                  lead: "Replaced the stacked <code class=\"inline-code\">setInterval</code> calls in <code class=\"inline-code\">IdleLoop.ts</code> with a single cancellable timer cleared on socket close.",
                  streamingTail: "Running the mock IMAP server reconnect tests now"
                }
              ]
            },
            {
              id: "sess-cli-mail",
              agentId: "claude",
              mode: "cli",
              status: "cli",
              waitingReason: "Running in a terminal on studio-mac",
              updatedAt: "Active 21m",
              machineName: "studio-mac"
            }
          ]
        }
      ]
    },
    {
      id: "pen-icons",
      name: "pen-icons",
      path: "~/Projects/pen-icons",
      directSessions: [
        {
          id: "sess-ag-direct",
          agentId: "antigravity",
          mode: "sdk",
          status: "waiting",
          waitingReason: "Review proposed plan: SVG viewBox audit",
          askType: "plan",
          updatedAt: "4m ago",
          continuedFromDesktop: false,
          streaming: false,
          turns: [
            {
              kind: "user",
              time: "18:20",
              text: "Audit the 24px icon set for off-grid stroke weights before we cut v0.4."
            },
            {
              kind: "assistant",
              time: "18:22",
              lead: "Found 7 icons with fractional <code class=\"inline-code\">stroke-width</code> values after export. Here is the cleanup plan before modifying any SVGs.",
              plan: {
                id: "plan-icons",
                title: "Proposed plan: Normalize 24px grid",
                desc: "Touches 7 files in icons/24/ and adds a CI check.",
                resolved: null,
                steps: [
                  "Snap stroke widths to 1.5px on all 7 flagged glyphs.",
                  "Center optical bounding boxes inside the 24×24 viewBox.",
                  "Add a bun check script rejecting fractional coordinates."
                ]
              }
            }
          ]
        }
      ],
      tasks: [
        {
          id: "tsk-pen-fit",
          projectId: "pen-icons",
          title: "Pen icon fit",
          branch: "fix/pen-icon-optical-fit",
          worktree: true,
          behind: 0,
          added: 14,
          deleted: 9,
          sessions: [
            {
              id: "sess-claude-pen",
              agentId: "claude",
              mode: "sdk",
              status: "interrupted",
              waitingReason: "Session interrupted",
              updatedAt: "19m ago",
              continuedFromDesktop: true,
              streaming: false,
              turns: [
                {
                  kind: "user",
                  time: "18:05",
                  text: "Tighten the nib angle on pen-nib.svg so it stays crisp at 16px."
                },
                {
                  kind: "assistant",
                  time: "18:06",
                  lead: "Adjusted the diagonal vertices in <code class=\"inline-code\">icons/16/pen-nib.svg</code> to align on 0.5px pixel centers. Interrupted before regenerating the preview sprite."
                }
              ]
            }
          ]
        }
      ]
    }
  ]
};
