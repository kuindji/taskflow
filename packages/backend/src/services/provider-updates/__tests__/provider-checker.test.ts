import { describe, expect, test } from "bun:test";
import type { AgentAvailability, AgentType } from "@taskflow/shared";
import { createProviderChecker } from "../provider-checker";
import { resolveProviderPlan, type LatestVersion } from "../provider-definitions";

type Plan = Awaited<ReturnType<typeof resolveProviderPlan>>;

function found(type: AgentType, version: string, path = `/bin/${type}`): AgentAvailability {
    return { type, available: true, path, version };
}

function missing(type: AgentType): AgentAvailability {
    return { type, available: false, path: "", version: "" };
}

/** A machine whose installed CLIs and published versions the test changes as it goes. */
function setup(...installed: AgentAvailability[]) {
    const agents = installed.map((agent) => ({ ...agent }));
    const machine = {
        installed: new Map(installed.map((agent) => [agent.type, agent])),
        latest: new Map<AgentType, LatestVersion | null>(),
        source: new Map<AgentType, string>(),
        command: new Map<AgentType, Plan["command"]>(),
        nodePath: null as string | null,
        node: "22.14.0" as string | null,
        updating: new Set<AgentType>(),
        beforeDetect: (_type: AgentType): Promise<void> | void => {},
        beforeLookup: (_type: AgentType): Promise<void> | void => {},
    };
    const calls = {
        lookups: [] as AgentType[],
        detected: [] as AgentType[],
        timeouts: [] as (number | undefined)[],
        changed: 0,
        checked: [] as Partial<Record<AgentType, string>>[],
    };
    const checker = createProviderChecker({
        agents,
        async detectAgent(type, timeoutMs) {
            calls.detected.push(type);
            calls.timeouts.push(timeoutMs);
            const agent = machine.installed.get(type) ?? missing(type);
            await machine.beforeDetect(type);
            return { ...agent };
        },
        resolvePlan: ({ type, path }) =>
            Promise.resolve({
                command: machine.command.get(type) ?? { argv: [path, "update"] },
                latestSource: machine.source.get(type) ?? type,
                nodePath: machine.nodePath,
                async lookupLatest() {
                    calls.lookups.push(type);
                    await machine.beforeLookup(type);
                    return machine.latest.get(type) ?? null;
                },
            }),
        nodeVersion: () => Promise.resolve(machine.node),
        isUpdating: (type) => machine.updating.has(type),
        onAgentsChanged: () => {
            calls.changed++;
        },
        onChecked: (versions) => {
            calls.checked.push(versions);
        },
        now: () => 1234,
    });
    return { agents, machine, calls, checker };
}

const row = (checker: ReturnType<typeof setup>["checker"], type: AgentType) =>
    checker.list().find((entry) => entry.type === type);

describe("availability", () => {
    test.each([
        ["2.6.6", "2.6.6", "current"],
        ["2.7.0", "2.6.6", "current"],
        ["2.6.5", "2.6.6", "available"],
        ["2.6.6-rc.1", "2.6.6", "available"],
        ["2.9.0", "2.10.0", "available"],
    ])("installed %s, latest %s: %s", async (installed, latest, availability) => {
        const { checker, machine } = setup(found("codex", `codex-cli ${installed}`));
        machine.latest.set("codex", { version: latest });
        await checker.check();
        expect(row(checker, "codex")).toMatchObject({ latest, availability });
    });

    test("is unknown while no lookup has succeeded", async () => {
        const { checker } = setup(found("codex", "1.0.0"));
        await checker.check();
        expect(checker.list()).toEqual([
            {
                type: "codex",
                installed: "1.0.0",
                latest: null,
                availability: "unknown",
                command: null,
            },
        ]);
    });

    test("is unknown, without a lookup, when the installed version is unreadable", async () => {
        const { checker, machine, calls } = setup(found("codex", "garbage"));
        machine.latest.set("codex", { version: "2.6.6" });
        await checker.check();
        expect(row(checker, "codex")).toMatchObject({
            installed: "",
            latest: null,
            availability: "unknown",
        });
        expect(calls.lookups).toEqual([]);
    });

    test("carries the command only when it can be run", async () => {
        const { checker, machine } = setup(found("codex", "1.0.0"), found("claude", "2.0.0"));
        machine.latest.set("codex", { version: "1.1.0" });
        machine.latest.set("claude", { version: "2.0.0" });
        await checker.check();
        expect(row(checker, "codex")?.command).toEqual({ argv: ["/bin/codex", "update"] });
        expect(row(checker, "claude")?.command).toBeNull();
    });

    test("lists only installed CLIs", async () => {
        const { checker } = setup(found("codex", "1.0.0"), missing("kimi"));
        await checker.check();
        expect(checker.list().map(({ type }) => type)).toEqual(["codex"]);
    });
});

describe("blocked", () => {
    test("without a command, with its reason", async () => {
        const { checker, machine } = setup(found("kimi", "0.29.2"));
        machine.latest.set("kimi", { version: "2.10.2" });
        machine.command.set("kimi", "Update it in a terminal with kimi upgrade");
        await checker.check();
        expect(row(checker, "kimi")).toMatchObject({
            availability: "blocked",
            blockedReason: "Update it in a terminal with kimi upgrade",
            command: null,
        });
    });

    test("without a command, but already current", async () => {
        const { checker, machine } = setup(found("kimi", "2.10.2"));
        machine.latest.set("kimi", { version: "2.10.2" });
        machine.command.set("kimi", "Update it in a terminal with kimi upgrade");
        await checker.check();
        expect(row(checker, "kimi")?.availability).toBe("current");
        expect(row(checker, "kimi")?.blockedReason).toBeUndefined();
    });

    function pi(nodeRange: string) {
        const context = setup(found("pi", "0.74.2"));
        context.machine.latest.set("pi", { version: "1.11.0", nodeRange });
        context.machine.nodePath = "/node/bin/node";
        return context;
    }

    test("by the Node this machine has", async () => {
        const { checker } = pi(">=22.19.0");
        await checker.check();
        expect(row(checker, "pi")).toMatchObject({
            availability: "blocked",
            blockedReason:
                "Needs Node 22.19.0 or newer (this machine uses 22.14.0). Restart Taskflow after updating Node.",
            command: null,
        });
    });

    test("by a range that is more than a minimum", async () => {
        const { checker } = pi("^20.1.0 || >=24");
        await checker.check();
        expect(row(checker, "pi")?.blockedReason).toBe(
            "Needs Node ^20.1.0 || >=24 (this machine uses 22.14.0). Restart Taskflow after updating Node.",
        );
    });

    test("not when Node is new enough, unknown, or not used", async () => {
        const { checker, machine } = pi(">=22.19.0");
        machine.node = "22.19.0";
        await checker.check();
        expect(row(checker, "pi")?.availability).toBe("available");
        for (const unreadable of [null, "unknown"]) {
            machine.node = unreadable;
            await checker.check();
            expect(row(checker, "pi")?.availability).toBe("available");
        }
        machine.node = "22.14.0";
        machine.nodePath = null;
        await checker.check();
        expect(row(checker, "pi")?.availability).toBe("available");
    });

    test("stays after a failed lookup", async () => {
        const { checker, machine } = pi(">=22.19.0");
        await checker.check();
        machine.latest.set("pi", null);
        await checker.check();
        expect(row(checker, "pi")).toMatchObject({ latest: "1.11.0", availability: "blocked" });
    });
});

describe("failed lookups", () => {
    test("keep the last good answer and compare with it again", async () => {
        const { checker, machine } = setup(found("codex", "1.0.0"));
        machine.latest.set("codex", { version: "1.1.0" });
        await checker.check();
        machine.latest.set("codex", null);
        await checker.check();
        expect(row(checker, "codex")?.availability).toBe("available");
        machine.installed.set("codex", found("codex", "1.1.0"));
        await checker.check();
        expect(row(checker, "codex")).toMatchObject({ latest: "1.1.0", availability: "current" });
    });

    test.each([
        ["missing", missing("opencode")],
        ["unreadable at a new path", found("opencode", "", "/new/opencode")],
    ])("keep the answer through a check that found the CLI %s", async (_case, meanwhile) => {
        const { checker, machine } = setup(found("opencode", "1.19.0"));
        machine.source.set("opencode", "opencode-ai");
        machine.latest.set("opencode", { version: "1.19.6" });
        await checker.check();
        machine.installed.set("opencode", meanwhile);
        machine.source.set("opencode", "@opencode/cli");
        await checker.check();
        machine.installed.set("opencode", found("opencode", "1.19.0", "/new/opencode"));
        machine.source.set("opencode", "opencode-ai");
        machine.latest.set("opencode", null);
        await checker.check();
        expect(row(checker, "opencode")).toMatchObject({
            latest: "1.19.6",
            availability: "available",
        });
    });

    test("drop an answer that came from another source", async () => {
        const { checker, machine } = setup(found("opencode", "1.19.0"));
        machine.source.set("opencode", "opencode-ai");
        machine.latest.set("opencode", { version: "1.19.6" });
        await checker.check();
        machine.source.set("opencode", "@opencode/cli");
        machine.latest.set("opencode", null);
        await checker.check();
        expect(row(checker, "opencode")).toMatchObject({ latest: null, availability: "unknown" });
        machine.source.set("opencode", "opencode-ai");
        await checker.check();
        expect(row(checker, "opencode")?.latest).toBeNull();
    });
});

describe("the shared agent list", () => {
    test("an upgraded CLI changes its entry in place, once", async () => {
        const { agents, checker, machine, calls } = setup(
            found("codex", "1.0.0"),
            found("claude", "2.0.0"),
        );
        const entry = agents[0];
        machine.installed.set("codex", found("codex", "1.1.0", "/new/codex"));
        await checker.check();
        expect(agents[0]).toBe(entry);
        expect(entry).toEqual(found("codex", "1.1.0", "/new/codex"));
        expect(calls.changed).toBe(1);
        await checker.check();
        expect(calls.changed).toBe(1);
    });

    test("a removed CLI loses its row", async () => {
        const { agents, checker, machine, calls } = setup(found("codex", "1.0.0"));
        await checker.check();
        machine.installed.delete("codex");
        await checker.check();
        expect(checker.list()).toEqual([]);
        expect(agents).toEqual([missing("codex")]);
        expect(calls.changed).toBe(1);
    });

    test("a probe that times out keeps the known version", async () => {
        const { agents, checker, machine, calls } = setup(found("codex", "1.0.0"));
        machine.latest.set("codex", { version: "1.1.0" });
        machine.installed.set("codex", found("codex", ""));
        await checker.check();
        expect(agents[0].version).toBe("1.0.0");
        expect(row(checker, "codex")).toMatchObject({
            installed: "1.0.0",
            availability: "available",
        });
        expect(calls.changed).toBe(0);
    });
});

describe("a probe that times out after the CLI moved", () => {
    test("does not give the other executable the old version", async () => {
        const { agents, checker, machine } = setup(found("opencode", "1.19.0", "/old/opencode"));
        machine.latest.set("opencode", { version: "1.19.6" });
        machine.installed.set("opencode", found("opencode", "", "/new/opencode"));
        await checker.check();
        expect(agents[0]).toEqual(found("opencode", "", "/new/opencode"));
        expect(row(checker, "opencode")).toMatchObject({ installed: "", availability: "unknown" });
    });
});

describe("onChecked", () => {
    test("reports readable versions, also when nothing changed", async () => {
        const { checker, machine, calls } = setup(
            found("claude", "2.0.0 (Claude Code)"),
            found("codex", "1.0.0"),
            found("pi", "0.74.2"),
            missing("kimi"),
        );
        machine.installed.set("codex", found("codex", ""));
        machine.updating.add("pi");
        await checker.check();
        await checker.check();
        expect(calls.checked).toEqual([{ claude: "2.0.0" }, { claude: "2.0.0" }]);
    });

    test("reports a refresh's own agent", async () => {
        const { checker, calls } = setup(found("claude", "2.0.0"), found("codex", "1.0.0"));
        await checker.refresh("codex");
        expect(calls.checked).toEqual([{ codex: "1.0.0" }]);
    });
});

describe("an agent being updated", () => {
    test("is not probed", async () => {
        const { agents, checker, machine, calls } = setup(found("codex", "1.0.0"));
        machine.latest.set("codex", { version: "1.1.0" });
        await checker.check();
        const before = checker.list();
        machine.updating.add("codex");
        machine.installed.delete("codex");
        await checker.check();
        expect(calls.detected).toEqual(["codex"]);
        expect(checker.list()).toEqual(before);
        expect(agents).toEqual([found("codex", "1.0.0")]);
    });

    test.each(["beforeDetect", "beforeLookup"] as const)(
        "keeps its entry and row when the update starts at %s",
        async (moment) => {
            const { agents, checker, machine, calls } = setup(found("codex", "1.0.0"));
            machine.latest.set("codex", { version: "1.1.0" });
            await checker.check();
            const before = checker.list();
            machine.installed.set("codex", found("codex", "1.0.5"));
            machine[moment] = () => {
                machine.updating.add("codex");
            };
            await checker.check();
            expect(checker.list()).toEqual(before);
            expect(agents).toEqual([found("codex", "1.0.0")]);
            expect(calls.changed).toBe(0);
            expect(calls.checked.at(-1)).toEqual({});
        },
    );

    test("keeps its last good release answer too", async () => {
        const { checker, machine } = setup(found("claude", "2.0.0"));
        machine.source.set("claude", "native");
        machine.latest.set("claude", { version: "2.1.0" });
        await checker.check();
        // Halfway through its update the CLI looks like an npm install.
        machine.source.set("claude", "npm");
        machine.beforeLookup = () => {
            machine.updating.add("claude");
        };
        await checker.check();
        machine.source.set("claude", "native");
        machine.latest.set("claude", null);
        expect((await checker.refresh("claude")).row).toMatchObject({
            latest: "2.1.0",
            availability: "available",
        });
    });

    test("is still read by refresh", async () => {
        const { checker, machine } = setup(found("codex", "1.0.0"));
        machine.updating.add("codex");
        machine.installed.set("codex", found("codex", "1.1.0"));
        expect((await checker.refresh("codex")).version).toBe("1.1.0");
    });
});

describe("refresh", () => {
    test("waits longer for a slow CLI than a check does", async () => {
        const { checker, calls } = setup(found("kimi", "1.0.0"));
        await checker.check();
        await checker.refresh("kimi");
        expect(calls.timeouts).toEqual([undefined, 30_000]);
    });

    test("returns this probe's version and the new row, reusing the known latest", async () => {
        const { agents, checker, machine, calls } = setup(found("codex", "1.0.0"));
        machine.latest.set("codex", { version: "1.1.0" });
        await checker.check();
        machine.installed.set("codex", found("codex", "1.1.0"));
        const result = await checker.refresh("codex");
        expect(result.version).toBe("1.1.0");
        expect(result.row).toMatchObject({ installed: "1.1.0", availability: "current" });
        expect(checker.list()).toEqual(result.row ? [result.row] : []);
        expect(agents[0].version).toBe("1.1.0");
        expect(calls.lookups).toEqual(["codex"]);
        expect(calls.changed).toBe(1);
    });

    test("gives version null when unreadable, and row null when the CLI is gone", async () => {
        const { checker, machine } = setup(found("codex", "1.0.0"));
        machine.installed.set("codex", found("codex", ""));
        const unreadable = await checker.refresh("codex");
        expect(unreadable.version).toBeNull();
        expect(unreadable.row?.installed).toBe("1.0.0");
        machine.installed.delete("codex");
        expect(await checker.refresh("codex")).toEqual({ version: null, row: null });
    });

    test("looks up again when the source changed, as OpenCode 1.x to 2.x does", async () => {
        const agent = found("opencode", "1.19.0", "/nowhere/opencode");
        const agents = [{ ...agent }];
        let installed = agent;
        const requested: string[] = [];
        const checker = createProviderChecker({
            agents,
            detectAgent: () => Promise.resolve({ ...installed }),
            resolvePlan: (entry) =>
                resolveProviderPlan(entry, {
                    platform: "darwin",
                    fetch: (url) => {
                        requested.push(url);
                        const version = url.includes("@opencode/cli") ? "2.6.7" : "1.19.6";
                        return Promise.resolve(Response.json({ version }));
                    },
                }),
            nodeVersion: () => Promise.resolve(null),
            isUpdating: () => false,
            onAgentsChanged: () => {},
            onChecked: () => {},
        });
        await checker.check();
        installed = { ...agent, version: "opencode v2.6.6" };
        const { row: updated } = await checker.refresh("opencode");
        expect(updated).toMatchObject({ latest: "2.6.7", availability: "available" });
        expect(requested).toEqual([
            "https://registry.npmjs.org/opencode-ai/latest",
            "https://registry.npmjs.org/@opencode/cli/latest",
        ]);
    });
});

describe("overlapping calls", () => {
    test("parallel checks share one run", async () => {
        const { checker, calls } = setup(found("codex", "1.0.0"), found("claude", "2.0.0"));
        expect(checker.lastCheckedAt()).toBeNull();
        await Promise.all([checker.check(), checker.check()]);
        expect([...calls.lookups].sort()).toEqual(["claude", "codex"]);
        expect(checker.lastCheckedAt()).toBe(1234);
        await checker.check();
        expect(calls.lookups).toHaveLength(4);
    });

    test("a refresh during a slow check ends with the newer version", async () => {
        const { agents, checker, machine } = setup(found("codex", "1.0.0"));
        machine.latest.set("codex", { version: "1.1.0" });
        const slow = Promise.withResolvers<null>();
        const probed = Promise.withResolvers<null>();
        machine.beforeDetect = () => {
            probed.resolve(null);
            return slow.promise.then(() => {});
        };
        const check = checker.check();
        await probed.promise; // the check has read 1.0.0
        machine.beforeDetect = () => {};
        machine.installed.set("codex", found("codex", "1.1.0"));
        const refresh = checker.refresh("codex");
        await Bun.sleep(5);
        slow.resolve(null);
        await Promise.all([check, refresh]);
        expect(agents[0].version).toBe("1.1.0");
        expect(row(checker, "codex")).toMatchObject({
            installed: "1.1.0",
            availability: "current",
        });
    });

    test("a failed run does not stop the next one", async () => {
        const { checker, machine } = setup(found("codex", "1.0.0"));
        machine.beforeDetect = () => Promise.reject(new Error("boom"));
        await checker.check().then(
            () => expect.unreachable(),
            (error: unknown) => {
                expect(String(error)).toContain("boom");
            },
        );
        machine.beforeDetect = () => {};
        await checker.check();
        expect((await checker.refresh("codex")).version).toBe("1.0.0");
    });
});
