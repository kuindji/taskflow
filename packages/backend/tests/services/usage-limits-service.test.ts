import { afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import type { AgentAccount, AppSettings, UsageLimitAgentType } from "@taskflow/shared";
import { mkdir, mkdtemp, rm, symlink } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { inheritedAgentHome } from "../../src/services/agent-accounts";
import { buildShellPath } from "../../src/services/shell-path";
import { createUsageLimitsService } from "../../src/services/usage-limits/service";
import type { UsageReader, UsageReadResult } from "../../src/services/usage-limits/types";

const START = Date.parse("2026-12-22T12:00:00.000Z");
const MINUTE = 60_000;
const FAILED: UsageReadResult = { status: "failed", message: "Couldn't read limits" };

function ok(usedPercent: number): UsageReadResult {
    const weekly = { usedPercent, resetsAt: null, windowMinutes: 10_080 };
    return { status: "ok", plan: "Pro", weekly };
}

function settingsWith(
    accounts: { claude?: AgentAccount[]; codex?: AgentAccount[] } = {},
    defaultAccount = "default",
): AppSettings {
    return {
        claude: { accounts: accounts.claude ?? [], defaultAccount },
        codex: { accounts: accounts.codex ?? [], defaultAccount: "default" },
    } as unknown as AppSettings;
}

interface Read {
    agent: UsageLimitAgentType;
    home: string | undefined;
    signal: AbortSignal;
}

function setup(
    options: {
        installed?: UsageLimitAgentType[];
        timeoutMs?: number;
        settings?: AppSettings;
        getSettings?: () => Promise<AppSettings>;
        realpath?: (path: string) => Promise<string>;
    } = {},
) {
    const reads: Read[] = [];
    const state = {
        time: START,
        settings: options.settings ?? settingsWith(),
        answer: (_read: Read): UsageReadResult | Promise<UsageReadResult> => ok(10),
    };
    const reader =
        (agent: UsageLimitAgentType): UsageReader =>
        async (env, signal) => {
            const home = { claude: env.CLAUDE_CONFIG_DIR, codex: env.CODEX_HOME, antigravity: "" }[
                agent
            ];
            const read = { agent, home, signal };
            reads.push(read);
            return state.answer(read);
        };
    const service = createUsageLimitsService({
        getSettings: options.getSettings ?? (() => Promise.resolve(state.settings)),
        readers: {
            claude: reader("claude"),
            codex: reader("codex"),
            antigravity: reader("antigravity"),
        },
        isInstalled: (agent) =>
            (options.installed ?? ["claude", "codex", "antigravity"]).includes(agent),
        now: () => state.time,
        realpath: options.realpath,
        timeoutMs: options.timeoutMs ?? 5_000,
    });
    return { service, state, reads };
}

// Starts a login shell once per process, which can take seconds on a busy machine.
beforeAll(() => {
    buildShellPath();
}, 15_000);

let dir: string;
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "usage-service-"));
});
afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

describe("accounts", () => {
    it("lists each agent's default account, then its configured ones", async () => {
        const work = { id: "w1", name: "Work", homeDir: join(dir, "work") };
        const { service, reads } = setup({ settings: settingsWith({ claude: [work] }) });
        const { accounts } = await service.get();
        expect(accounts.map(({ id, agent, label }) => [id, agent, label])).toEqual([
            ["claude:default", "claude", "Claude"],
            ["claude:w1", "claude", "Work"],
            ["codex:default", "codex", "Codex"],
            ["antigravity:default", "antigravity", "Antigravity"],
        ]);
        expect(reads.map(({ home }) => home)).toContain(work.homeDir);
        expect(accounts[0]).toEqual({
            id: "claude:default",
            agent: "claude",
            label: "Claude",
            plan: "Pro",
            weekly: { usedPercent: 10, resetsAt: null, windowMinutes: 10_080 },
            readAt: "2026-12-22T12:00:00.000Z",
            error: null,
        });
    });

    it("has no row for an agent that isn't installed or an API-key account", async () => {
        const { service, state, reads } = setup({ installed: ["claude", "codex"] });
        state.answer = ({ agent }) => (agent === "claude" ? { status: "not-applicable" } : ok(1));
        expect((await service.get()).accounts.map(({ id }) => id)).toEqual(["codex:default"]);
        expect(reads.map(({ agent }) => agent)).toEqual(["claude", "codex"]);
    });

    it("reads a folder once, also when it is reached through a link", async () => {
        const home = inheritedAgentHome("claude");
        const real = join(dir, "real");
        const link = join(dir, "link");
        await mkdir(real);
        await symlink(real, link);
        const { service, reads } = setup({
            installed: ["claude"],
            settings: settingsWith({
                claude: [
                    { id: "same", name: "Same", homeDir: `${home}/` },
                    { id: "real", name: "Real", homeDir: real },
                    { id: "link", name: "Link", homeDir: link },
                ],
            }),
        });
        const { accounts } = await service.get();
        expect(accounts.map(({ label }) => label)).toEqual(["Claude", "Real"]);
        expect(reads).toHaveLength(2);
    });

    it("reads the native folder for the default row, whatever the default account is", async () => {
        const work = { id: "w1", name: "Work", homeDir: join(dir, "work") };
        const { service, reads } = setup({
            installed: ["claude"],
            settings: settingsWith({ claude: [work] }, "w1"),
        });
        await service.get();
        expect(reads.map(({ home }) => home)).toEqual([
            process.env.CLAUDE_CONFIG_DIR,
            work.homeDir,
        ]);
    });

    it("never shows a reading under another folder, and drops deleted accounts", async () => {
        const work = { id: "w1", name: "Work", homeDir: join(dir, "one") };
        const { service, state } = setup({
            installed: ["claude"],
            settings: settingsWith({ claude: [work] }),
        });
        await service.get();
        state.answer = () => FAILED;
        state.settings = settingsWith({ claude: [{ ...work, homeDir: join(dir, "two") }] });
        const moved = (await service.get()).accounts[1];
        expect(moved).toMatchObject({ id: "claude:w1", weekly: null, readAt: null, plan: null });
        expect(moved.error?.kind).toBe("failed");

        state.settings = settingsWith();
        expect((await service.get()).accounts.map(({ id }) => id)).toEqual(["claude:default"]);
    });

    it("leaves out an account that was moved or deleted while its read ran", async () => {
        const work = { id: "w1", name: "Work", homeDir: join(dir, "one") };
        for (const accounts of [[{ ...work, homeDir: join(dir, "two") }], []]) {
            const { service, state } = setup({
                installed: ["claude"],
                settings: settingsWith({ claude: [work] }),
            });
            state.answer = ({ home }) => {
                if (home === work.homeDir) state.settings = settingsWith({ claude: accounts });
                return ok(10);
            };
            const ids = (await service.get()).accounts.map(({ id }) => id);
            expect(ids).toEqual(["claude:default"]);
        }
    });

    it("sends the typed name and nothing about the folder", async () => {
        const homeDir = join(dir, "private-folder");
        const work = { id: "w1", name: "me@example.com", homeDir };
        const { service } = setup({ settings: settingsWith({ claude: [work] }) });
        const response = await service.get();
        expect(response.accounts[1].label).toBe("me@example.com");
        expect(JSON.stringify(response)).not.toContain("private-folder");
    });
});

describe("throttling", () => {
    it("reads again only two minutes after the last attempt", async () => {
        const { service, state, reads } = setup({ installed: ["codex"] });
        const first = await service.get();
        state.answer = () => ok(20);
        state.time = START + 119_000;
        expect(await service.get()).toEqual(first);
        expect(reads).toHaveLength(1);
        state.time = START + 120_000;
        const { accounts } = await service.get();
        expect(reads).toHaveLength(2);
        expect(accounts[0].weekly?.usedPercent).toBe(20);
        expect(accounts[0].readAt).toBe("2026-12-22T12:02:00.000Z");
    });

    it("counts the two minutes from the start of a slow read", async () => {
        const { service, state, reads } = setup({ installed: ["codex"] });
        state.answer = () => {
            state.time += 20_000;
            return ok(1);
        };
        await service.get();
        state.time = START + 120_000;
        await service.get();
        expect(reads).toHaveLength(2);
    });

    it("shares one read between simultaneous requests", async () => {
        const { service, reads } = setup();
        const [first, second] = await Promise.all([service.get(), service.get()]);
        expect(reads).toHaveLength(3);
        expect(second).toEqual(first);
    });

    it("keeps the last Codex reading and its time through a failure", async () => {
        const { service, state, reads } = setup({ installed: ["codex"] });
        const good = (await service.get()).accounts[0];
        state.answer = () => FAILED;
        state.time = START + 2 * MINUTE;
        expect((await service.get()).accounts[0]).toEqual({
            ...good,
            error: { kind: "failed", message: "Couldn't read limits", retryAt: null },
        });
        state.time = START + 4 * MINUTE;
        await service.get();
        expect(reads).toHaveLength(3);
    });

    it("waits longer after each failed Claude read", async () => {
        const { service, state, reads } = setup({ installed: ["claude"] });
        state.answer = () => FAILED;
        const at = async (minutes: number, seconds = 0) => {
            state.time = START + minutes * MINUTE + seconds * 1_000;
            return (await service.get()).accounts[0];
        };
        const attempts = [0, 10, 40, 100, 160];
        for (const [index, minutes] of attempts.entries()) {
            if (minutes > 0) await at(minutes, -1);
            expect(reads).toHaveLength(index);
            const { error } = await at(minutes);
            expect(reads).toHaveLength(index + 1);
            const next = attempts[index + 1] ?? 220;
            expect(error?.retryAt).toBe(new Date(START + next * MINUTE).toISOString());
        }

        state.answer = () => ok(5);
        expect((await at(220)).error).toBeNull();
        await at(222, -1);
        expect(reads).toHaveLength(6);
        await at(222);
        expect(reads).toHaveLength(7);

        // The ladder starts over after a success.
        state.answer = () => FAILED;
        expect((await at(224)).error?.retryAt).toBe(new Date(START + 234 * MINUTE).toISOString());
    });

    it("goes on with the longer Claude waits after a signed-out answer", async () => {
        const { service, state } = setup({ installed: ["claude"] });
        const at = async (minutes: number, result: UsageReadResult) => {
            state.answer = () => result;
            state.time = START + minutes * MINUTE;
            return (await service.get()).accounts[0];
        };
        await at(0, FAILED);
        await at(10, { status: "signed-out" });
        expect((await at(12, FAILED)).error?.retryAt).toBe(
            new Date(START + 42 * MINUTE).toISOString(),
        );
    });

    it("drops the reading of a signed-out account and tries again after two minutes", async () => {
        const { service, state, reads } = setup({ installed: ["claude"] });
        await service.get();
        state.answer = () => ({ status: "signed-out" });
        state.time = START + 2 * MINUTE;
        expect((await service.get()).accounts[0]).toMatchObject({
            plan: null,
            weekly: null,
            readAt: null,
            error: { kind: "signed-out", message: "Not signed in", retryAt: null },
        });
        state.time = START + 4 * MINUTE;
        await service.get();
        expect(reads).toHaveLength(3);
    });
});

describe("stopping", () => {
    it("gives up on a silent agent without hiding the others", async () => {
        const { service, state, reads } = setup({ timeoutMs: 50 });
        let answer: (result: UsageReadResult) => void = () => {};
        state.answer = ({ agent }) =>
            agent === "codex" ? new Promise((settle) => (answer = settle)) : ok(10);
        const { accounts } = await service.get();
        expect(accounts.map(({ weekly }) => weekly?.usedPercent)).toEqual([10, undefined, 10]);
        expect(accounts[1].error?.message).toBe("Couldn't read limits");
        expect(reads.find(({ agent }) => agent === "codex")?.signal.aborted).toBe(true);

        answer(ok(99));
        await Bun.sleep(5);
        expect((await service.get()).accounts).toEqual(accounts);
    });

    it("doesn't wait for a folder on a stalled drive", async () => {
        const stalled = { id: "w1", name: "Work", homeDir: join(dir, "stalled") };
        const { service, reads } = setup({
            settings: settingsWith({ claude: [stalled] }),
            realpath: (path) =>
                path === stalled.homeDir ? new Promise(() => {}) : Promise.resolve(path),
        });
        const startedAt = Date.now();
        const { accounts } = await service.get();
        // Read under a guessed folder, it would escape the waits kept for the real one.
        expect(reads.map(({ home }) => home)).not.toContain(stalled.homeDir);
        expect(accounts.map(({ label }) => label)).toEqual(["Claude", "Codex", "Antigravity"]);
        // Twice one second: before the reads and in the check after them.
        expect(Date.now() - startedAt).toBeLessThan(3_000);
    });

    it("skips a folder that can't be looked up, unless it is only missing", async () => {
        for (const [code, rows] of [
            ["EIO", 0],
            ["ENOENT", 1],
        ] as const) {
            const { service, reads } = setup({
                installed: ["claude"],
                realpath: () => Promise.reject(Object.assign(new Error(code), { code })),
            });
            expect((await service.get()).accounts).toHaveLength(rows);
            expect(reads).toHaveLength(rows);
        }
    });

    it("dispose aborts a running read, waits for its cleanup and allows no new one", async () => {
        const { service, state, reads } = setup({ installed: ["codex"] });
        let cleaned = false;
        state.answer = ({ signal }) =>
            new Promise((settle) => {
                signal.addEventListener("abort", () => {
                    setTimeout(() => {
                        cleaned = true;
                        settle(FAILED);
                    }, 100);
                });
            });
        const running = service.get();
        await Bun.sleep(20);
        await service.dispose();
        expect(cleaned).toBe(true);
        await running;
        state.time += 60 * MINUTE;
        await service.get();
        expect(reads).toHaveLength(1);
    });

    it("dispose still waits for a read that timed out before", async () => {
        const { service, state } = setup({ installed: ["codex"], timeoutMs: 20 });
        let cleaned = false;
        state.answer = async () => {
            await Bun.sleep(150);
            cleaned = true;
            return FAILED;
        };
        await service.get();
        expect(cleaned).toBe(false);
        await service.dispose();
        expect(cleaned).toBe(true);
    });

    it("dispose gives up after two seconds", async () => {
        const { service, state } = setup({ installed: ["codex"], timeoutMs: 20 });
        state.answer = () => new Promise(() => {});
        await service.get();
        const startedAt = Date.now();
        await service.dispose();
        const took = Date.now() - startedAt;
        expect(took).toBeGreaterThanOrEqual(1_900);
        expect(took).toBeLessThan(2_500);
    });

    it("starts nothing when disposed while the settings load", async () => {
        let load: (settings: AppSettings) => void = () => {};
        const loaded = new Promise<AppSettings>((settle) => (load = settle));
        const { service, reads } = setup({ getSettings: () => loaded });
        const pending = service.get();
        await service.dispose();
        load(settingsWith());
        await pending;
        expect(reads).toHaveLength(0);
    });
});
