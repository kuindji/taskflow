import { afterAll, beforeAll, expect, test } from "bun:test";
import { MSG } from "@taskflow/shared";
import { closeConnection, openConnection } from "@/lib/connection-registry";
import { startTestServer, type TestServer } from "@/lib/test-ws-server";
import { cachedFileStat } from "./file-stat";

let server: TestServer;

beforeAll(async () => {
    server = startTestServer("stats", (type) =>
        type === MSG.FILE_STAT ? { exists: true, isDirectory: false } : {},
    );
    await openConnection("stats", server.origin);
});

afterAll(() => {
    closeConnection("stats", "detach");
    server.stop();
});

test("asks once for a path that many places name at the same time", async () => {
    const found = await Promise.all([1, 2, 3].map(() => cachedFileStat("stats", "/repo/a.ts")));
    expect(found.every((stat) => stat.exists)).toBe(true);
    expect(server.received.filter((r) => r.type === MSG.FILE_STAT)).toHaveLength(1);
});

test("a machine that can't be reached is asked again", async () => {
    expect((await cachedFileStat("late", "/repo/b.ts")).exists).toBe(false);
    const late = startTestServer("late", () => ({ exists: true, isDirectory: false }));
    await openConnection("late", late.origin);
    expect((await cachedFileStat("late", "/repo/b.ts")).exists).toBe(true);
    closeConnection("late", "detach");
    late.stop();
});
