import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from "bun:test";
import type { SdkSecretRequestItem, SecretRequestDetails } from "@taskflow/shared";
import { deferred } from "../../../../tests/deferred";
import { expectRejects } from "../../../../tests/expect-rejects";
import type { ClientContext } from "../../../ws/router";
import { DataDirGate } from "../../data-dir-gate";
import type { SecretFiles } from "../secret-files";
import { createSecretRequestService, type SecretRequestService } from "../secret-request-service";

const CHAT = "chat-1";
const DETAILS: SecretRequestDetails = { label: "TEST_KEY", reason: "For the test." };
const VALUE = "made-up-value-123";
const SAVE = { type: "save", values: { value: VALUE } };
const PHONE: ClientContext = { clientId: "m1", principal: "mobile", mobileSessionId: "phone-1" };
const WAIT_MS = 300_000;
const ANSWERED = "This request was already answered.";
const CLOSED = "This request was closed.";

/** Holds requests as the manager does: one change at a time, written before it is shown. */
class FakeChats {
    readonly items = new Map<string, SdkSecretRequestItem>();
    readonly log: string[] = [];
    closed = false;
    phoneRevoked = false;
    /** A write waits for this, after its change was decided. */
    held: Promise<void> | null = null;
    failingWrites = 0;
    onShown: ((item: SdkSecretRequestItem) => void) | undefined;
    readonly stops: string[] = [];
    /** Between the click on Stop and the moment it reaches the service. */
    stopping = false;
    private tail: Promise<unknown> = Promise.resolve();

    private write(
        compute: () => SdkSecretRequestItem | null,
    ): Promise<SdkSecretRequestItem | null> {
        const done = this.tail.then(async () => {
            if (this.closed) throw new Error("SDK session is closing");
            const next = compute();
            if (!next) return null;
            if (this.held) await this.held;
            if (this.failingWrites > 0) {
                this.failingWrites -= 1;
                throw new Error("disk full");
            }
            this.items.set(next.id, next);
            this.log.push(next.delivery ?? next.status);
            this.onShown?.(next);
            return next;
        });
        this.tail = done.catch(() => undefined);
        return done;
    }

    async openSecretRequest(_sessionId: string, id: string, details: SecretRequestDetails) {
        const item = await this.write(() => ({
            ...details,
            id,
            turnId: "t1",
            createdAt: "2026-12-23T12:00:00.000Z",
            kind: "secret_request",
            status: "pending",
        }));
        if (!item) throw new Error("not opened");
        return item;
    }

    getSecretRequest(_sessionId: string, id: string) {
        return this.closed ? null : (this.items.get(id) ?? null);
    }

    changeSecretRequest(
        _sessionId: string,
        id: string,
        change: (current: SdkSecretRequestItem) => SdkSecretRequestItem | null,
        callerCtx?: ClientContext,
    ) {
        return this.write(() => {
            if (callerCtx?.principal === "mobile" && this.phoneRevoked) {
                throw new Error("Mobile session has been revoked");
            }
            const current = this.items.get(id);
            return current ? change(current) : null;
        });
    }

    stopState(sessionId: string) {
        return {
            count: this.stops.filter((id) => id === sessionId).length,
            stopping: this.stopping,
        };
    }

    only(): SdkSecretRequestItem {
        const [item] = this.items.values();
        if (!item) throw new Error("No request");
        return item;
    }
}

class FakeFiles implements Pick<SecretFiles, "save" | "exist" | "remove"> {
    readonly saved = new Map<string, string>();
    held: Promise<void> | null = null;
    failure: Error | null = null;
    private count = 0;

    async save(values: Record<string, string>) {
        if (this.held) await this.held;
        if (this.failure) throw this.failure;
        const paths: Record<string, string> = {};
        for (const [key, value] of Object.entries(values)) {
            const path = `/secrets/${(this.count += 1)}`;
            this.saved.set(path, value);
            paths[key] = path;
        }
        return paths;
    }

    async exist(paths: string[]) {
        return paths.every((path) => this.saved.has(path));
    }

    async remove(paths: string[]) {
        for (const path of paths) this.saved.delete(path);
    }
}

let chats: FakeChats;
let files: FakeFiles;
let gate: DataDirGate;
let service: SecretRequestService;
let printed: unknown[][];
let spies: { mockRestore(): void }[];

beforeEach(() => {
    jest.useFakeTimers();
    chats = new FakeChats();
    files = new FakeFiles();
    gate = new DataDirGate();
    service = createSecretRequestService({ files, chats, gate, waitMs: () => WAIT_MS });
    printed = [];
    spies = (["log", "warn", "error"] as const).map((level) =>
        spyOn(console, level).mockImplementation((...args: unknown[]) => {
            printed.push(args);
        }),
    );
});

afterEach(() => {
    jest.useRealTimers();
    for (const spy of spies) spy.mockRestore();
    expect(JSON.stringify(printed)).not.toContain(VALUE);
});

async function flush(): Promise<void> {
    for (let i = 0; i < 100; i += 1) await Promise.resolve();
}

/** The owner clicks Stop. The chat may first save that its queue is on hold. */
function startStop(sessionId = CHAT): () => void {
    chats.stops.push(sessionId);
    chats.stopping = true;
    return () => {
        service.hooks.stopRequested(sessionId);
        chats.stopping = false;
    };
}

function stop(sessionId = CHAT): void {
    startStop(sessionId)();
}

/** The agent's call, with the card on screen. */
async function ask() {
    const connection = new AbortController();
    const result = service.request(CHAT, DETAILS, connection.signal);
    const ended = { value: false };
    result.then(
        () => (ended.value = true),
        () => (ended.value = true),
    );
    await flush();
    const id = [...chats.items.keys()].at(-1);
    if (!id) throw new Error("No card");
    return { connection, result, ended, id };
}

/** Whether a restart has to wait for work right now. */
async function restartWaits(): Promise<boolean> {
    await flush();
    return gate.oldestInFlight() !== null;
}

describe("how a call ends", () => {
    test("an answer reaches the agent as a path", async () => {
        const call = await ask();
        expect(chats.only()).toMatchObject({ ...DETAILS, status: "pending" });
        expect(service.hooks.isWaiting(CHAT)).toBe(true);
        expect(service.hooks.isWaiting("another-chat")).toBe(false);

        await service.answer(CHAT, call.id, SAVE);
        const { outcome, handedOver } = await call.result;
        expect(outcome).toEqual({ status: "saved", files: { value: "/secrets/1" } });
        expect(files.saved.get("/secrets/1")).toBe(VALUE);
        expect(service.hooks.isWaiting(CHAT)).toBe(false);
        expect(chats.only()).toMatchObject({ status: "saved", delivery: "sending" });

        await handedOver("sent");
        expect(chats.only().delivery).toBe("sent");
    });

    test("a refusal reaches the agent without files", async () => {
        const call = await ask();
        await service.answer(CHAT, call.id, { type: "decline" });
        const { outcome, handedOver } = await call.result;
        expect(outcome).toEqual({ status: "declined" });
        await handedOver("sent");
        expect(chats.only()).toMatchObject({ status: "declined", delivery: "sent" });
        expect(chats.only().files).toBeUndefined();
    });

    test("the time limit leaves the card open", async () => {
        const call = await ask();
        jest.advanceTimersByTime(WAIT_MS - 1);
        await flush();
        expect(call.ended.value).toBe(false);
        jest.advanceTimersByTime(1);
        expect((await call.result).outcome).toEqual({ status: "waiting" });
        expect(chats.only().status).toBe("pending");
        expect(service.hooks.isWaiting(CHAT)).toBe(false);
    });

    test("a dropped connection leaves the card open", async () => {
        const call = await ask();
        call.connection.abort();
        const { outcome, handedOver } = await call.result;
        expect(outcome).toEqual({ status: "waiting" });
        await handedOver("dropped");
        expect(chats.only().status).toBe("pending");
        expect(chats.only().delivery).toBeUndefined();
    });

    test("a connection that dropped before the card was there leaves the card open", async () => {
        const { outcome } = await service.request(CHAT, DETAILS, AbortSignal.abort());
        expect(outcome).toEqual({ status: "waiting" });
        expect(chats.only().status).toBe("pending");
    });

    test("a message of the owner ends every call of the chat", async () => {
        const first = await ask();
        const second = await ask();
        service.hooks.messageSent("another-chat");
        await flush();
        expect(first.ended.value).toBe(false);
        service.hooks.messageSent(CHAT);
        expect((await first.result).outcome).toEqual({ status: "waiting" });
        expect((await second.result).outcome).toEqual({ status: "waiting" });
        expect([...chats.items.values()].map(({ status }) => status)).toEqual([
            "pending",
            "pending",
        ]);
    });

    test("a stop closes the card", async () => {
        const call = await ask();
        stop();
        expect((await call.result).outcome).toEqual({ status: "cancelled" });
        expect(chats.only().status).toBe("cancelled");
        await expectRejects(service.answer(CHAT, call.id, SAVE), CLOSED);
        expect(files.saved.size).toBe(0);
    });

    test("a stop before the card is there closes it, too", async () => {
        const result = service.request(CHAT, DETAILS, new AbortController().signal);
        stop();
        expect((await result).outcome).toEqual({ status: "cancelled" });
        expect(chats.only().status).toBe("cancelled");
    });

    test("closing the chat ends the call", async () => {
        const call = await ask();
        service.hooks.closing(CHAT);
        chats.closed = true;
        expect((await call.result).outcome).toEqual({ status: "cancelled" });
        expect(printed).toEqual([]);
    });

    test("a stop wins over a dropped connection in the same moment", async () => {
        for (const order of ["stop first", "drop first"]) {
            chats.items.clear();
            const call = await ask();
            if (order === "drop first") call.connection.abort();
            stop();
            call.connection.abort();
            expect((await call.result).outcome).toEqual({ status: "cancelled" });
            expect(chats.only().status).toBe("cancelled");
        }
    });

    test("a stop leaves a card alone whose call has ended", async () => {
        const call = await ask();
        call.connection.abort();
        await call.result;
        stop();
        await flush();
        expect(chats.only().status).toBe("pending");
    });

    test("no card opens while Taskflow restarts", async () => {
        await gate.close(0, { message: "Restarting" });
        await expectRejects(
            service.request(CHAT, DETAILS, new AbortController().signal),
            "Restarting",
        );
        expect(chats.items.size).toBe(0);
        expect(service.hooks.isWaiting(CHAT)).toBe(false);
    });

    test("a card that can't be opened is an error and leaves no call behind", async () => {
        chats.failingWrites = 1;
        await expectRejects(
            service.request(CHAT, DETAILS, new AbortController().signal),
            "disk full",
        );
        expect(service.hooks.isWaiting(CHAT)).toBe(false);
        expect(jest.getTimerCount()).toBe(0);
    });

    test("a waiting call doesn't hold up a restart by itself", async () => {
        await ask();
        expect(await restartWaits()).toBe(false);
    });
});

describe("an answer after the call has ended", () => {
    async function askAndLeave() {
        const call = await ask();
        jest.advanceTimersByTime(WAIT_MS);
        await call.result;
        return call;
    }

    test("goes to the chat for delivery", async () => {
        const { id } = await askAndLeave();
        await service.answer(CHAT, id, SAVE);
        expect(chats.only()).toMatchObject({
            status: "saved",
            delivery: "queued",
            files: { value: "/secrets/1" },
        });
        expect(await restartWaits()).toBe(false);
    });

    test("works for a card from before a restart", async () => {
        const { id } = await ask();
        const restarted = createSecretRequestService({ files, chats, gate, waitMs: () => WAIT_MS });
        await restarted.answer(CHAT, id, { type: "decline" });
        expect(chats.only()).toMatchObject({ status: "declined", delivery: "queued" });
    });

    test("isn't sent by itself when the owner stops the chat meanwhile", async () => {
        const { id } = await askAndLeave();
        const saving = deferred();
        files.held = saving.promise;
        const answered = service.answer(CHAT, id, SAVE);
        await flush();
        stop("another-chat");
        stop();
        saving.resolve();
        await answered;
        expect(chats.only()).toMatchObject({ status: "saved", delivery: "unconfirmed" });
    });
});

describe("a late answer and a stop that is still on its way", () => {
    async function lateCard() {
        const call = await ask();
        call.connection.abort();
        await call.result;
        return call.id;
    }

    test("the stop came after the answer: the owner decides", async () => {
        const id = await lateCard();
        const saving = deferred();
        files.held = saving.promise;
        const answered = service.answer(CHAT, id, SAVE);
        await flush();
        const finishStop = startStop();
        saving.resolve();
        await answered;
        finishStop();
        expect(chats.only().delivery).toBe("unconfirmed");
    });

    test("the stop came before the answer: it is delivered", async () => {
        const id = await lateCard();
        const finishStop = startStop();
        await service.answer(CHAT, id, SAVE);
        finishStop();
        expect(chats.only().delivery).toBe("queued");
    });
});

describe("an answer in the same moment as something else", () => {
    const ends: [string, (call: Awaited<ReturnType<typeof ask>>) => void][] = [
        ["the time limit", () => jest.advanceTimersByTime(WAIT_MS)],
        ["a dropped connection", (call) => call.connection.abort()],
        ["a message", () => service.hooks.messageSent(CHAT)],
    ];

    for (const [name, end] of ends) {
        test(`${name} right before the answer: it is delivered later`, async () => {
            const call = await ask();
            const answered = service.answer(CHAT, call.id, SAVE);
            end(call);
            await answered;
            expect((await call.result).outcome).toEqual({ status: "waiting" });
            expect(chats.only().delivery).toBe("queued");
        });

        test(`${name} while the answer is written: the call returns it`, async () => {
            const call = await ask();
            const writing = deferred();
            chats.held = writing.promise;
            const answered = service.answer(CHAT, call.id, SAVE);
            await flush();
            end(call);
            await flush();
            expect(call.ended.value).toBe(false);
            writing.resolve();
            await answered;
            const { outcome, handedOver } = await call.result;
            expect(outcome.status).toBe("saved");
            await handedOver("dropped");
            expect(chats.log).toEqual(["pending", "sending", "queued"]);
        });

        test(`${name} during a write that fails: the call ends that way`, async () => {
            const call = await ask();
            const writing = deferred();
            chats.held = writing.promise;
            chats.failingWrites = 1;
            const answered = service.answer(CHAT, call.id, SAVE);
            const refused = expectRejects(answered, "disk full");
            await flush();
            end(call);
            writing.resolve();
            await refused;
            expect((await call.result).outcome).toEqual({ status: "waiting" });
            expect(chats.only().status).toBe("pending");
            expect(files.saved.size).toBe(0);
        });
    }

    test("a stop during a write that fails closes the card, whatever else came", async () => {
        const call = await ask();
        const writing = deferred();
        chats.held = writing.promise;
        chats.failingWrites = 1;
        const refused = expectRejects(service.answer(CHAT, call.id, SAVE), "disk full");
        await flush();
        stop();
        call.connection.abort();
        writing.resolve();
        await refused;
        expect((await call.result).outcome).toEqual({ status: "cancelled" });
        expect(chats.only().status).toBe("cancelled");
    });

    test("a stop while the files are written: refused, nothing is kept", async () => {
        const call = await ask();
        const saving = deferred();
        files.held = saving.promise;
        const refused = expectRejects(service.answer(CHAT, call.id, SAVE), CLOSED);
        await flush();
        stop();
        saving.resolve();
        await refused;
        expect((await call.result).outcome).toEqual({ status: "cancelled" });
        expect(files.saved.size).toBe(0);
    });

    test("a stop that is still on its way: refused, nothing is kept", async () => {
        const call = await ask();
        const finishStop = startStop();
        await expectRejects(service.answer(CHAT, call.id, SAVE), CLOSED);
        expect(files.saved.size).toBe(0);
        finishStop();
        expect((await call.result).outcome).toEqual({ status: "cancelled" });
        expect(chats.only().status).toBe("cancelled");
    });

    test("the chat closes while the files are written: refused, nothing is kept", async () => {
        const call = await ask();
        const saving = deferred();
        files.held = saving.promise;
        const refused = expectRejects(service.answer(CHAT, call.id, SAVE), "closing");
        await flush();
        service.hooks.closing(CHAT);
        chats.closed = true;
        saving.resolve();
        await refused;
        expect(files.saved.size).toBe(0);
    });

    test("a phone revoked while the files are written: refused, the call waits on", async () => {
        const call = await ask();
        const saving = deferred();
        files.held = saving.promise;
        const refused = expectRejects(service.answer(CHAT, call.id, SAVE, PHONE), "revoked");
        await flush();
        chats.phoneRevoked = true;
        saving.resolve();
        await refused;
        expect(files.saved.size).toBe(0);
        expect(service.hooks.isWaiting(CHAT)).toBe(true);
        expect(chats.only().status).toBe("pending");
    });

    test("in the tick the card is shown", async () => {
        const answers: Promise<void>[] = [];
        chats.onShown = ({ id, status }) => {
            if (status === "pending") answers.push(service.answer(CHAT, id, SAVE));
        };
        const { outcome } = await service.request(CHAT, DETAILS, new AbortController().signal);
        await Promise.all(answers);
        expect(outcome.status).toBe("saved");
    });

    test("two devices: the first wins, the other hears about it", async () => {
        const call = await ask();
        const first = service.answer(CHAT, call.id, SAVE);
        const second = expectRejects(service.answer(CHAT, call.id, SAVE), ANSWERED);
        await first;
        await second;
        expect((await call.result).outcome).toEqual({
            status: "saved",
            files: { value: "/secrets/1" },
        });
        expect([...files.saved.keys()]).toEqual(["/secrets/1"]);
        await expectRejects(service.answer(CHAT, call.id, { type: "decline" }), ANSWERED);
    });

    test("two devices: when the first write fails, the second one counts", async () => {
        const call = await ask();
        chats.failingWrites = 1;
        const first = expectRejects(service.answer(CHAT, call.id, SAVE), "disk full");
        const second = service.answer(CHAT, call.id, SAVE);
        await first;
        await second;
        const { outcome, handedOver } = await call.result;
        expect(outcome).toEqual({ status: "saved", files: { value: "/secrets/2" } });
        expect(await restartWaits()).toBe(true);
        await handedOver("sent");
        expect(await restartWaits()).toBe(false);
        expect(chats.only().delivery).toBe("sent");
    });

    test("after a failed write a second try works", async () => {
        const call = await ask();
        chats.failingWrites = 1;
        await expectRejects(service.answer(CHAT, call.id, SAVE), "disk full");
        expect(files.saved.size).toBe(0);
        expect(service.hooks.isWaiting(CHAT)).toBe(true);
        expect(await restartWaits()).toBe(false);
        await service.answer(CHAT, call.id, SAVE);
        expect((await call.result).outcome.status).toBe("saved");
    });
});

describe("handing over", () => {
    test("a restart waits from the answer until its fate is written, not for the delivery", async () => {
        const call = await ask();
        await service.answer(CHAT, call.id, SAVE);
        const { handedOver } = await call.result;
        expect(await restartWaits()).toBe(true);
        const writing = deferred();
        chats.held = writing.promise;
        const done = handedOver("dropped");
        expect(await restartWaits()).toBe(true);
        writing.resolve();
        await done;
        expect(chats.only().delivery).toBe("queued");
        expect(await restartWaits()).toBe(false);
    });

    test("a dropped answer isn't sent again by itself after a stop", async () => {
        const call = await ask();
        await service.answer(CHAT, call.id, SAVE);
        const { handedOver } = await call.result;
        stop();
        await handedOver("dropped");
        expect(chats.only().delivery).toBe("unconfirmed");
    });

    test("in a chat that has closed it changes nothing and frees the restart", async () => {
        const call = await ask();
        await service.answer(CHAT, call.id, SAVE);
        const { handedOver } = await call.result;
        chats.closed = true;
        await handedOver("dropped");
        expect(chats.only().delivery).toBe("sending");
        expect(await restartWaits()).toBe(false);
    });
});

describe("an answer that may not have arrived", () => {
    async function unconfirmed() {
        const call = await ask();
        await service.answer(CHAT, call.id, SAVE);
        stop();
        await (await call.result).handedOver("dropped");
        expect(chats.only().delivery).toBe("unconfirmed");
        return call.id;
    }

    test("is sent again when the owner says so", async () => {
        const id = await unconfirmed();
        await service.answer(CHAT, id, { type: "resend" });
        expect(chats.only()).toMatchObject({
            status: "saved",
            delivery: "queued",
            files: { value: "/secrets/1" },
        });
        await expectRejects(service.answer(CHAT, id, { type: "resend" }), ANSWERED);
    });

    test("asks for the key again when its file is gone", async () => {
        const id = await unconfirmed();
        files.saved.clear();
        await service.answer(CHAT, id, { type: "resend" });
        expect(chats.only().status).toBe("pending");
        expect(chats.only().delivery).toBeUndefined();
        expect(chats.only().files).toBeUndefined();
        await service.answer(CHAT, id, SAVE);
        expect(chats.only().delivery).toBe("queued");
    });

    test("can be dismissed; the file stays", async () => {
        const id = await unconfirmed();
        await service.answer(CHAT, id, { type: "dismiss" });
        expect(chats.only().status).toBe("saved");
        expect(chats.only().delivery).toBeUndefined();
        expect(files.saved.size).toBe(1);
    });

    test("only then", async () => {
        const { id } = await ask();
        for (const type of ["resend", "dismiss"]) {
            await expectRejects(service.answer(CHAT, id, { type }));
        }
        expect(chats.only().status).toBe("pending");
        expect(service.hooks.isWaiting(CHAT)).toBe(true);
    });
});

describe("what a failing answer says", () => {
    test("never the value", async () => {
        const { id } = await ask();
        const bad: unknown[] = [
            undefined,
            VALUE,
            { type: VALUE },
            { type: "save" },
            { type: "save", values: VALUE },
            { type: "save", values: { [VALUE]: VALUE } },
            { type: "save", values: { value: `${VALUE}\n${VALUE}` } },
            { type: "save", values: { value: VALUE.repeat(500) } },
        ];
        const messages: string[] = [];
        const note = (error: unknown) => messages.push(String(error));
        for (const reply of bad) await service.answer(CHAT, id, reply).then(note, note);
        files.failure = Object.assign(new Error(`no space for ${VALUE}`), { code: "ENOSPC" });
        await service.answer(CHAT, id, SAVE).then(note, note);
        expect(messages).toHaveLength(bad.length + 1);
        expect(messages.join("\n")).not.toContain("undefined");
        expect(messages.join("\n")).not.toContain(VALUE);
        expect(messages.at(-1)).toContain("ENOSPC");
        expect(chats.only().status).toBe("pending");
        expect(service.hooks.isWaiting(CHAT)).toBe(true);
    });

    test("an unknown request was closed", async () => {
        await expectRejects(service.answer(CHAT, "nope", SAVE), CLOSED);
    });
});

test("knows whether the files of an answer are still there", async () => {
    files.saved.set("/secrets/9", VALUE);
    expect(await service.hooks.filesExist({ value: "/secrets/9" })).toBe(true);
    expect(await service.hooks.filesExist({ value: "/secrets/9", b: "/secrets/8" })).toBe(false);
});
