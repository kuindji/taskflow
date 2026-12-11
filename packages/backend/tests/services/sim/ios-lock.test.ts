import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { acquireIosLock } from "../../../src/services/sim/ios-lock";
import { SimTabConflictError } from "../../../src/services/sim/types";

const tempDirs: string[] = [];
async function expectReject(promise: Promise<unknown>): Promise<unknown> {
    try {
        await promise;
    } catch (error) {
        return error;
    }
    throw new Error("Expected promise to reject");
}
function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "tf-ios-lock-test-"));
    tempDirs.push(dir);
    return dir;
}

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir) rmSync(dir, { recursive: true, force: true });
    }
});

describe("acquireIosLock", () => {
    test("prevents concurrent ownership when owning PID is alive and allows re-acquire after release", async () => {
        const lockDir = makeTempDir();
        const lock = await acquireIosLock(
            "UDID-1",
            { instanceId: "main", tabId: "tab-1" },
            { lockDir, pid: 1001, isPidAlive: (p) => p === 1001 },
        );

        const conflictErr = await expectReject(
            acquireIosLock(
                "UDID-1",
                { instanceId: "dev", tabId: "tab-2" },
                { lockDir, pid: 1002, isPidAlive: (p) => p === 1001 || p === 1002 },
            ),
        );
        expect(conflictErr).toBeInstanceOf(SimTabConflictError);

        await lock.release();

        const lock2 = await acquireIosLock(
            "UDID-1",
            { instanceId: "dev", tabId: "tab-2" },
            { lockDir, pid: 1002, isPidAlive: (p) => p === 1002 },
        );
        await lock2.release();
    });

    test("recovers stale lock left by a dead process and release does not delete another owner's lock", async () => {
        const lockDir = makeTempDir();
        const stale = await acquireIosLock(
            "UDID-2",
            { instanceId: "main", tabId: "tab-old" },
            { lockDir, pid: 9999, isPidAlive: () => false },
        );

        const fresh = await acquireIosLock(
            "UDID-2",
            { instanceId: "dev", tabId: "tab-new" },
            { lockDir, pid: 2002, isPidAlive: (p) => p === 2002 },
        );

        // Releasing the stale handle must not remove fresh's lock
        await stale.release();
        const stillLockedErr = await expectReject(
            acquireIosLock(
                "UDID-2",
                { instanceId: "third", tabId: "tab-3" },
                { lockDir, pid: 3003, isPidAlive: (p) => p === 2002 },
            ),
        );
        expect(stillLockedErr).toBeInstanceOf(SimTabConflictError);

        await fresh.release();
    });
});
