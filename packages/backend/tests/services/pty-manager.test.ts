import { describe, it, expect, afterEach } from "bun:test";
import { PtyManager } from "../../src/services/pty-manager";
import { tmpdir } from "os";

const isWindows = process.platform === "win32";
const testShell = isWindows ? (process.env.COMSPEC ?? "cmd.exe") : "/bin/sh";
const testCwd = isWindows ? tmpdir() : "/tmp";

async function whenExited(manager: PtyManager, id: string): Promise<void> {
    while (manager.isExiting(id)) await Bun.sleep(5);
}

describe("PtyManager", () => {
    const manager = new PtyManager();

    afterEach(() => {
        manager.closeAll();
    });

    it("spawns a shell session and receives output", async () => {
        let output = "";
        const command = isWindows ? testShell : "echo";
        const args = isWindows ? ["/c", "echo", "hello-pty-test"] : ["hello-pty-test"];
        const sessionId = manager.spawn({
            command,
            args,
            cwd: testCwd,
            onData: (data) => {
                output += data;
            },
            onExit: () => {},
        });

        expect(sessionId).toBeTruthy();
        await new Promise((resolve) => setTimeout(resolve, 3000));
        expect(output).toContain("hello-pty-test");
    });

    it("sends input to a session", async () => {
        let output = "";
        const command = isWindows ? testShell : "/bin/cat";
        const args = isWindows ? [] : [];
        const sessionId = manager.spawn({
            command,
            args,
            cwd: testCwd,
            onData: (data) => {
                output += data;
            },
            onExit: () => {},
        });

        await new Promise((resolve) => setTimeout(resolve, 1000));
        const input = isWindows ? "echo test-input\r\n" : "test-input\n";
        manager.write(sessionId, input);
        await new Promise((resolve) => setTimeout(resolve, 1000));
        expect(output).toContain("test-input");
        const snapshot = manager.getScrollback(sessionId);
        expect(snapshot.data).toContain("test-input");
        expect(snapshot.lastSequence).toBeGreaterThan(0);
        manager.close(sessionId);
    });

    it.skipIf(isWindows)(
        "applies early resize requests before the first screen update",
        async () => {
            let output = "";
            const sessionId = manager.spawn({
                command: testShell,
                args: ["-lc", "sleep 0.2; stty size"],
                cwd: testCwd,
                onData: (data) => {
                    output += data;
                },
                onExit: () => {},
            });

            manager.resize(sessionId, { cols: 80, rows: 24 });
            await new Promise((resolve) => setTimeout(resolve, 1000));
            expect(output).toContain("24 80");
        },
    );

    it.skipIf(isWindows)("sets COLORTERM=truecolor for PTY sessions", async () => {
        let output = "";
        const sessionId = manager.spawn({
            command: testShell,
            args: ["-lc", 'printf %s "$COLORTERM"'],
            cwd: testCwd,
            onData: (data) => {
                output += data;
            },
            onExit: () => {},
        });

        expect(sessionId).toBeTruthy();
        await new Promise((resolve) => setTimeout(resolve, 1000));
        expect(output).toContain("truecolor");
    });

    it("lists active sessions", async () => {
        const command = isWindows ? testShell : "/bin/cat";
        const id1 = manager.spawn({
            command,
            args: [],
            cwd: testCwd,
            onData: () => {},
            onExit: () => {},
        });
        const id2 = manager.spawn({
            command,
            args: [],
            cwd: testCwd,
            onData: () => {},
            onExit: () => {},
        });
        // On Windows, the bridge needs a moment to start
        await new Promise((resolve) => setTimeout(resolve, 1000));
        const sessions = manager.list();
        expect(sessions).toContain(id1);
        expect(sessions).toContain(id2);
    });

    it("closes a session", async () => {
        const command = isWindows ? testShell : "/bin/cat";
        const sessionId = manager.spawn({
            command,
            args: [],
            cwd: testCwd,
            onData: () => {},
            onExit: () => {},
        });
        // On Windows, wait for bridge to start before closing
        await new Promise((resolve) => setTimeout(resolve, 500));
        manager.close(sessionId);
        expect(manager.list()).not.toContain(sessionId);
    });

    it.skipIf(isWindows)("closing an interactive shell ends its process", async () => {
        let exited = false;
        const sessionId = manager.spawn({
            command: "/bin/bash",
            args: ["--norc", "--noprofile", "-i"],
            cwd: testCwd,
            onData: () => {},
            onExit: () => {
                exited = true;
            },
        });
        await new Promise((resolve) => setTimeout(resolve, 500));
        manager.close(sessionId);
        const deadline = Date.now() + 3000;
        while (!exited && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
        expect(exited).toBe(true);
    });
});

describe("PtyManager initialInput", () => {
    const manager = new PtyManager();

    afterEach(() => {
        manager.closeAll();
    });

    it.skipIf(isWindows)(
        "injects initial input once startup output goes quiet, then submits it",
        async () => {
            let output = "";
            manager.spawn({
                // prints startup output like a TUI, then waits for a submitted line;
                // `stty -echo` + `read` proves the trailing Enter actually arrived —
                // PTY echo alone would show the paste without the submit.
                command: "/bin/sh",
                args: [
                    "-c",
                    "stty -echo; printf 'booting\\033[?2004h\\n'; IFS= read -r line; printf 'got:%s\\n' \"$line\"",
                ],
                cwd: testCwd,
                onData: (data) => {
                    output += data;
                },
                onExit: () => {},
                initialInput: "hello injected world",
            });
            // startup output + quiet window (500ms) + submit delay (50ms) + slack
            await new Promise((resolve) => setTimeout(resolve, 2000));
            expect(output).toContain("booting");
            // the payload only appears after "got:" once read receives the newline
            // (the bracketed-paste escape bytes may surround it inside the line)
            expect(output).toMatch(/got:.*hello injected world/);
        },
    );

    it.skipIf(isWindows)("waits through a silent start until pastes are accepted", async () => {
        let output = "";
        manager.spawn({
            // Kimi: one query, silence while it loads, and only then an input box.
            command: "/bin/sh",
            args: [
                "-c",
                "printf 'loading'; sleep 1; printf '\\033[?2004hready'; IFS= read -r line",
            ],
            cwd: testCwd,
            onData: (data) => {
                output += data;
            },
            onExit: () => {},
            initialInput: "echoed input",
        });
        await new Promise((resolve) => setTimeout(resolve, 2500));
        expect(output).toMatch(/loading.*ready.*echoed input/s);
    });

    it.skipIf(isWindows)("waits again when pastes are switched off meanwhile", async () => {
        let output = "";
        manager.spawn({
            command: "/bin/sh",
            args: [
                "-c",
                "printf '\\033[?2004h'; sleep 0.2; printf '\\033[?2004l'; sleep 1; printf '\\033[?2004hready'; IFS= read -r line",
            ],
            cwd: testCwd,
            onData: (data) => {
                output += data;
            },
            onExit: () => {},
            initialInput: "echoed input",
        });
        await new Promise((resolve) => setTimeout(resolve, 2700));
        expect(output).toMatch(/ready.*echoed input/s);
    });

    it.skipIf(isWindows)("does not write while newer output is still being read", async () => {
        const slow = new PtyManager({
            write: (terminal, data, done) => {
                const delay = data.includes("busy") ? 600 : 0;
                setTimeout(() => terminal.write(data, done), delay);
            },
        });
        let output = "";
        try {
            slow.spawn({
                command: "/bin/sh",
                args: [
                    "-c",
                    "printf '\\033[?2004h'; sleep 0.3; printf '\\033[?2004lbusy'; IFS= read -r line",
                ],
                cwd: testCwd,
                onData: (data) => {
                    output += data;
                },
                onExit: () => {},
                initialInput: "echoed input",
            });
            await new Promise((resolve) => setTimeout(resolve, 1800));
            expect(output).toContain("busy");
            expect(output).not.toContain("echoed input");
        } finally {
            slow.closeAll();
        }
    });

    it.skipIf(isWindows)("does not write when no initialInput is given", async () => {
        let output = "";
        manager.spawn({
            command: "/bin/cat",
            args: [],
            cwd: testCwd,
            onData: (data) => {
                output += data;
            },
            onExit: () => {},
        });
        await new Promise((resolve) => setTimeout(resolve, 800));
        expect(output).toBe("");
    });

    it.skipIf(isWindows)(
        "close() before the quiet window elapses cancels the pending injection",
        async () => {
            let output = "";
            const id = manager.spawn({
                command: "/bin/sh",
                args: ["-c", "printf 'booting\\033[?2004h\\n'; exec cat"],
                cwd: testCwd,
                onData: (data) => {
                    output += data;
                },
                onExit: () => {},
                initialInput: "should never appear",
            });
            // close while the quiet window is still pending
            await new Promise((resolve) => setTimeout(resolve, 200));
            manager.close(id);
            await new Promise((resolve) => setTimeout(resolve, 800));
            expect(output).not.toContain("should never appear");
        },
    );
});

describe.skipIf(isWindows)("PtyManager exits", () => {
    /** Ignores the hangup for a moment, so its exit comes well after `close`. */
    const slowToExit = {
        command: "/bin/sh",
        args: ["-c", "trap 'sleep 0.4; exit 3' HUP TERM; echo ready; while :; do sleep 0.05; done"],
        cwd: testCwd,
    };

    function startSlow(manager: PtyManager, id: string, onExit: (closed: boolean) => void) {
        return new Promise<void>((resolve) => {
            manager.spawn({
                ...slowToExit,
                id,
                onData: () => resolve(),
                onExit: (_code, closed) => onExit(closed),
            });
        });
    }

    it("waits for a closed process, and not for one that is running", async () => {
        const manager = new PtyManager();
        const exits: boolean[] = [];
        await startSlow(manager, "a", (closed) => exits.push(closed));
        await whenExited(manager, "a");
        expect(exits).toEqual([]);

        manager.close("a");
        expect(exits).toEqual([]);
        await whenExited(manager, "a");
        expect(exits).toEqual([true]);
        await whenExited(manager, "a");
    });

    it("leaves a new process with the same id alone when the old one exits", async () => {
        const manager = new PtyManager();
        let oldExited = false;
        await startSlow(manager, "a", () => (oldExited = true));
        manager.close("a");
        manager.spawn({
            id: "a",
            command: "/bin/cat",
            args: [],
            cwd: testCwd,
            onData: () => {},
            onExit: () => {},
        });
        await whenExited(manager, "a");
        expect(oldExited).toBe(true);
        expect(manager.has("a")).toBe(true);
        manager.write("a", "still here\n");
        manager.closeAll();
        await whenExited(manager, "a");
    });

    it("says when a process ended by itself", async () => {
        const manager = new PtyManager();
        const exit = await new Promise<{ code: number; closed: boolean }>((resolve) => {
            manager.spawn({
                command: "/bin/sh",
                args: ["-c", "exit 4"],
                cwd: testCwd,
                onData: () => {},
                onExit: (code, closed) => resolve({ code, closed }),
            });
        });
        expect(exit).toEqual({ code: 4, closed: false });
    });

    it("reports everything written to a session", () => {
        const inputs: Array<[string, string]> = [];
        const manager = new PtyManager({ onInput: (id, data) => inputs.push([id, data]) });
        manager.spawn({
            id: "a",
            command: "/bin/cat",
            args: [],
            cwd: testCwd,
            onData: () => {},
            onExit: () => {},
        });
        manager.write("a", "hi");
        manager.write("a", "\r");
        expect(inputs).toEqual([
            ["a", "hi"],
            ["a", "\r"],
        ]);
        manager.closeAll();
    });
});
