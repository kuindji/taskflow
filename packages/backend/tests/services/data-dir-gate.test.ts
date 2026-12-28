import { expect, it } from "bun:test";
import { MSG } from "@taskflow/shared";
import {
    DataDirChangingError,
    DataDirGate,
    isUngatedMessage,
    isUngatedApiPath,
} from "../../src/services/data-dir-gate";
import { expectRejects } from "../expect-rejects";

it("refuses new work while closed and admits it again once opened", async () => {
    const gate = new DataDirGate();
    expect(await gate.close(1_000)).toBe(true);
    let ran = false;
    const work = async () => {
        ran = true;
    };

    await expectRejects(gate.run(work), "changing its data folder");
    expect(gate.tryRun(work)).toBeNull();
    expect(ran).toBe(false);

    gate.open();
    await gate.run(work);
    expect(ran).toBe(true);
});

it("closing waits for admitted and tracked work to finish", async () => {
    const gate = new DataDirGate();
    const request = Promise.withResolvers<undefined>();
    const background = Promise.withResolvers<undefined>();
    const finished: string[] = [];
    const admitted = gate.run(async () => {
        await request.promise;
        finished.push("request");
    });
    const tracked = gate.track(
        background.promise.then(() => {
            finished.push("background");
        }),
    );

    const closing = gate.close(1_000).then((drained) => {
        finished.push("closed");
        return drained;
    });
    request.resolve(undefined);
    await admitted;
    expect(finished).toEqual(["request"]);
    background.resolve(undefined);

    expect(await closing).toBe(true);
    await tracked;
    expect(finished).toEqual(["request", "background", "closed"]);
    expect(gate.isClosed).toBe(true);
});

it("gives up and reopens when admitted work does not drain in time", async () => {
    const gate = new DataDirGate();
    const stuck = Promise.withResolvers<undefined>();
    const admitted = gate.run(() => stuck.promise);

    expect(await gate.close(10)).toBe(false);
    expect(gate.isClosed).toBe(false);
    stuck.resolve(undefined);
    await admitted;
});

it("refuses a second close while the first holds the gate", async () => {
    const gate = new DataDirGate();
    expect(await gate.close(1_000)).toBe(true);

    let error: unknown;
    try {
        await gate.close(1_000);
    } catch (caught) {
        error = caught;
    }
    expect(error).toBeInstanceOf(DataDirChangingError);
});

it("names the oldest work in flight until it finishes", async () => {
    const gate = new DataDirGate();
    expect(gate.oldestInFlight()).toBeNull();
    const first = Promise.withResolvers<undefined>();
    const second = Promise.withResolvers<undefined>();
    const push = gate.run(() => first.promise, "git:push");
    const tracked = gate.track(second.promise);

    const oldest = gate.oldestInFlight();
    expect(oldest?.label).toBe("git:push");
    expect(Number.isFinite(Date.parse(oldest?.since ?? ""))).toBe(true);
    first.resolve(undefined);
    await push;
    expect(gate.oldestInFlight()?.label).toBe("Background work");
    second.resolve(undefined);
    await tracked;
    expect(gate.oldestInFlight()).toBeNull();
});

it("tells refused requests why, and only until it opens again", async () => {
    const gate = new DataDirGate();
    await gate.close(1_000, { message: "Taskflow is restarting." });
    await expectRejects(
        gate.run(async () => {}),
        "Taskflow is restarting.",
    );
    gate.open();
    await gate.close(1_000);
    await expectRejects(
        gate.run(async () => {}),
        "changing its data folder",
    );
});

it("stays closed after a timeout when asked to", async () => {
    const gate = new DataDirGate();
    const stuck = Promise.withResolvers<undefined>();
    const admitted = gate.run(() => stuck.promise);

    expect(await gate.close(10, { keepClosed: true })).toBe(false);
    expect(gate.isClosed).toBe(true);
    stuck.resolve(undefined);
    await admitted;
});

it("opens at once when the close is aborted", async () => {
    const gate = new DataDirGate();
    const stuck = Promise.withResolvers<undefined>();
    const admitted = gate.run(() => stuck.promise);
    const abort = new AbortController();

    const closing = gate.close(60_000, { keepClosed: true, signal: abort.signal });
    abort.abort();
    expect(await closing).toBe(false);
    expect(gate.isClosed).toBe(false);
    expect(await gate.close(60_000, { signal: abort.signal })).toBe(false);
    expect(gate.isClosed).toBe(false);
    stuck.resolve(undefined);
    await admitted;
});

it("lets a usage limits read through: it can outlast the wait for running requests", () => {
    expect(isUngatedApiPath("/api/usage-limits")).toBe(true);
    expect(isUngatedMessage(MSG.USAGE_LIMITS_GET)).toBe(true);
    expect(isUngatedMessage(MSG.DEV_SERVER_LIST)).toBe(true);
    expect(isUngatedMessage(MSG.DEV_SERVER_STOP)).toBe(false);
    expect(isUngatedMessage(MSG.TASK_LIST)).toBe(false);
});
