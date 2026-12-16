import { describe, expect, test } from "bun:test";

import {
    NativeSocketRouter,
    type NativeSocketEvents,
    type NativeSocketModule,
} from "./websocket-events";

type Listener<K extends keyof NativeSocketEvents> = (event: NativeSocketEvents[K]) => void;

class FakeModule implements NativeSocketModule {
    nextId = 1;
    sent: Array<[number, string]> = [];
    closed: Array<[number, number, string]> = [];
    listeners = new Map<keyof NativeSocketEvents, Set<Listener<keyof NativeSocketEvents>>>();

    connect(): number {
        return this.nextId++;
    }
    sendText(id: number, text: string): void {
        this.sent.push([id, text]);
    }
    close(id: number, code: number, reason: string): void {
        this.closed.push([id, code, reason]);
    }
    addListener<K extends keyof NativeSocketEvents>(event: K, listener: Listener<K>) {
        const set = this.listeners.get(event) ?? new Set();
        set.add(listener as Listener<keyof NativeSocketEvents>);
        this.listeners.set(event, set);
        return { remove: () => set.delete(listener as Listener<keyof NativeSocketEvents>) };
    }
    emit<K extends keyof NativeSocketEvents>(event: K, payload: NativeSocketEvents[K]): void {
        for (const listener of this.listeners.get(event) ?? []) listener(payload);
    }
}

function setup() {
    const native = new FakeModule();
    const router = new NativeSocketRouter(native);
    const socket = router.open("wss://studio.ts.net/ws", ["taskflow.mobile.token"]);
    const calls: string[] = [];
    socket.onopen = () => calls.push("open");
    socket.onmessage = (event) => calls.push(`message:${String(event.data)}`);
    socket.onerror = () => calls.push("error");
    socket.onclose = (event) => calls.push(`close:${event.code}:${event.reason ?? ""}`);
    return { native, router, socket, calls };
}

describe("NativeSocketRouter", () => {
    test("send before open throws", () => {
        const { socket } = setup();
        expect(() => socket.send("x")).toThrow("socket not open");
    });

    test("readyState follows 0 -> 1 -> 3 and callbacks map the events", () => {
        const { native, socket, calls } = setup();
        expect(socket.readyState).toBe(0);
        native.emit("open", { id: 1 });
        expect(socket.readyState).toBe(1);
        socket.send("hello");
        expect(native.sent).toEqual([[1, "hello"]]);
        native.emit("message", { id: 1, text: "reply" });
        native.emit("error", { id: 1, message: "boom" });
        native.emit("close", { id: 1, code: 4401, reason: "revoked" });
        expect(socket.readyState).toBe(3);
        expect(calls).toEqual(["open", "message:reply", "error", "close:4401:revoked"]);
    });

    test("a close without a code maps to 1006", () => {
        const { native, calls } = setup();
        native.emit("close", { id: 1 });
        expect(calls).toEqual(["close:1006:"]);
    });

    test("no callback fires after close", () => {
        const { native, socket, calls } = setup();
        native.emit("open", { id: 1 });
        native.emit("close", { id: 1, code: 1000, reason: "" });
        native.emit("message", { id: 1, text: "late" });
        native.emit("error", { id: 1, message: "late" });
        native.emit("close", { id: 1, code: 1001, reason: "" });
        expect(calls).toEqual(["open", "close:1000:"]);
        expect(() => socket.send("x")).toThrow("socket not open");
    });

    test("events for another socket are ignored", () => {
        const { native, router, calls } = setup();
        const other = router.open("wss://studio.ts.net/ws", []);
        const otherCalls: string[] = [];
        other.onopen = () => otherCalls.push("open");
        native.emit("open", { id: 2 });
        expect(calls).toEqual([]);
        expect(otherCalls).toEqual(["open"]);
    });

    test("close() asks the module once and keeps reporting the close event", () => {
        const { native, socket, calls } = setup();
        native.emit("open", { id: 1 });
        socket.close(1000, "bye");
        socket.close(1000, "again");
        expect(native.closed).toEqual([[1, 1000, "bye"]]);
        expect(socket.readyState).toBe(2);
        native.emit("close", { id: 1, code: 1000, reason: "bye" });
        expect(socket.readyState).toBe(3);
        expect(calls).toEqual(["open", "close:1000:bye"]);
    });

    test("a binary message without text is dropped", () => {
        const { native, calls } = setup();
        native.emit("open", { id: 1 });
        native.emit("message", { id: 1 });
        expect(calls).toEqual(["open"]);
    });
});
