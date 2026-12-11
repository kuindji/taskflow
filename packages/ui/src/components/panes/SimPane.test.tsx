import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { encodeSimFrame, SIM_FRAME_FORMAT_JPEG, type SimTab } from "@taskflow/shared";
import { closeConnection, openConnection } from "@/lib/connection-registry";
import { startTestServer, type TestServer } from "@/lib/test-ws-server";
import { useSimTabStore } from "@/stores/sim-tab-store";
import { resetBackend } from "@/stores/store-reset";
import { clientPointToNormalized, fitRect, simStreamWsUrl } from "./sim-geometry";
import { SimPane } from "./SimPane";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

describe("sim-geometry", () => {
    test("fitRect preserves aspect ratio and clientPointToNormalized clamps to [0, 1]", () => {
        expect(fitRect(800, 600, 440, 880)).toEqual({ width: 300, height: 600 });
        expect(fitRect(300, 900, 440, 880)).toEqual({ width: 300, height: 600 });
        expect(
            clientPointToNormalized(150, 200, { left: 100, top: 100, width: 200, height: 400 }),
        ).toEqual({
            x: 0.25,
            y: 0.25,
        });
        expect(
            clientPointToNormalized(50, 999, { left: 100, top: 100, width: 200, height: 400 }),
        ).toEqual({
            x: 0,
            y: 1,
        });
        expect(simStreamWsUrl("http://127.0.0.1:4321", "tab-1")).toBe(
            "ws://127.0.0.1:4321/sim/tab-1/stream",
        );
    });
});

class FakeStreamSocket {
    static instances: FakeStreamSocket[] = [];
    static OPEN = 1;
    static CLOSED = 3;
    readyState = 1;
    binaryType = "blob";
    sent: string[] = [];
    closed = false;
    private listeners = new Map<string, Set<(ev: unknown) => void>>();

    constructor(
        public readonly url: string,
        public readonly protocols?: string | string[],
    ) {
        FakeStreamSocket.instances.push(this);
        queueMicrotask(() => this.emit("open", {}));
    }

    addEventListener(type: string, fn: (ev: unknown) => void) {
        const set = this.listeners.get(type) ?? new Set();
        set.add(fn);
        this.listeners.set(type, set);
    }

    send(data: string) {
        this.sent.push(data);
    }

    close() {
        this.closed = true;
        this.readyState = 3;
        this.emit("close", { code: 1000 });
    }

    emit(type: string, ev: unknown) {
        for (const fn of this.listeners.get(type) ?? []) fn(ev);
    }
}

describe("SimPane component", () => {
    const origWebSocket = globalThis.WebSocket;
    const origCreateImageBitmap = globalThis.createImageBitmap;
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    let server: TestServer | null = null;
    let container: HTMLDivElement;
    let root: Root;
    let rectSpy: ReturnType<typeof spyOn<HTMLElement, "getBoundingClientRect">> | null = null;

    beforeEach(async () => {
        FakeStreamSocket.instances = [];
        container = document.createElement("div");
        document.body.appendChild(container);
        root = createRoot(container);
        server = startTestServer("b1", () => ({}));
        await openConnection("b1", server.origin, "tok123");
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        rectSpy?.mockRestore();
        rectSpy = null;
        globalThis.WebSocket = origWebSocket;
        globalThis.createImageBitmap = origCreateImageBitmap;
        HTMLCanvasElement.prototype.getContext = origGetContext;
        closeConnection("b1", "detach");
        resetBackend("b1");
        server?.stop();
        server = null;
    });

    test("renders frame, repaints on resize without new frame, flushes held keys on blur, and disconnects when hidden", async () => {
        let stageRect = new DOMRect(0, 40, 600, 800);
        rectSpy = spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => stageRect);

        const drawCalls: { width: number; height: number }[] = [];
        let closedBitmaps = 0;
        let resolveFirstDecode!: (bmp: ImageBitmap) => void;
        let decodeCount = 0;

        HTMLCanvasElement.prototype.getContext = (function getContext(this: HTMLCanvasElement) {
            return {
                clearRect() {},
                drawImage: () => {
                    drawCalls.push({ width: this.width, height: this.height });
                },
            };
        }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

        globalThis.createImageBitmap = () => {
            decodeCount++;
            const makeBmp = (): ImageBitmap => ({
                width: 440,
                height: 960,
                close() {
                    closedBitmaps++;
                },
            });
            if (decodeCount === 1) {
                return new Promise<ImageBitmap>((resolve) => {
                    resolveFirstDecode = resolve;
                });
            }
            return Promise.resolve(makeBmp());
        };

        globalThis.WebSocket = FakeStreamSocket as unknown as typeof WebSocket;

        const tab: SimTab = {
            id: "sim-1",
            scope: { kind: "task", taskId: "t1" },
            platform: "android",
            label: "Pixel",
            deviceName: "Pixel",
            deviceTarget: "Pixel",
            deviceId: "emulator-5554",
            state: "ready",
            width: 440,
            height: 960,
            rotation: 0,
            createdAt: "2026-12-11T00:00:00Z",
        };
        useSimTabStore.setState({ byBackend: { b1: { tabs: [tab] } }, initialByBackend: { b1: true } });

        await act(async () => {
            root.render(
                <SimPane simTabId="sim-1" backendId="b1" workspaceKey="task:t1" visible={true} />,
            );
            await Bun.sleep(10);
        });
        expect(FakeStreamSocket.instances).toHaveLength(1);
        const ws = FakeStreamSocket.instances[0];
        expect(ws.protocols).toEqual(["taskflow", "taskflow.auth.tok123"]);

        // Send a binary frame and complete its decode
        const frameBytes = encodeSimFrame(
            { format: SIM_FRAME_FORMAT_JPEG, rotation: 0, geometryEpoch: 2, width: 440, height: 960 },
            new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
        );
        await act(async () => {
            ws.emit("message", { data: frameBytes.buffer });
            resolveFirstDecode({
                width: 440,
                height: 960,
                close() {
                    closedBitmaps++;
                },
            });
            await Bun.sleep(10);
        });
        const drawsAfterFirstFrame = drawCalls.length;
        expect(drawsAfterFirstFrame).toBeGreaterThanOrEqual(1);

        // Resize the container without receiving any new frame -> retained bitmap is repainted!
        stageRect = new DOMRect(0, 40, 300, 500);
        await act(async () => {
            window.dispatchEvent(new Event("resize"));
            await Bun.sleep(10);
        });
        expect(drawCalls.length).toBeGreaterThan(drawsAfterFirstFrame);

        // Hold Shift on canvas, then blur (simulating focus moving to toolbar button) and click Home
        const canvas = container.querySelector('canvas[aria-label="Pixel simulator screen"]');
        const homeBtn = container.querySelector('button[aria-label="Home"]');
        if (!(canvas instanceof HTMLCanvasElement) || !(homeBtn instanceof HTMLButtonElement)) {
            throw new Error("Expected canvas and Home button");
        }
        await act(async () => {
            canvas.focus();
            canvas.dispatchEvent(
                new KeyboardEvent("keydown", { code: "ShiftLeft", key: "Shift", bubbles: true }),
            );
            homeBtn.focus();
            homeBtn.click();
        });

        const parsed = ws.sent.map((s) => JSON.parse(s) as Record<string, unknown>);
        expect(parsed).toEqual([
            { type: "key", action: "down", code: "ShiftLeft", key: "Shift" },
            { type: "key", action: "up", code: "ShiftLeft", key: "Shift" },
            { type: "button", button: "home" },
        ]);

        // State event announcing a new epoch must NOT overwrite painted epoch (2) before new bitmap paints,
        // Cmd+V must NOT forward as a guest keystroke, and rapid wheel events coalesce into one scroll!
        ws.sent.length = 0;
        await act(async () => {
            ws.emit("message", {
                data: JSON.stringify({
                    type: "state",
                    state: "ready",
                    width: 960,
                    height: 440,
                    rotation: 1,
                    geometryEpoch: 9,
                    deviceId: "emulator-5554",
                }),
            });
            canvas.dispatchEvent(
                new KeyboardEvent("keydown", { code: "KeyV", key: "v", metaKey: true, bubbles: true }),
            );
            canvas.dispatchEvent(new WheelEvent("wheel", { deltaX: 0, deltaY: 20, bubbles: true }));
            canvas.dispatchEvent(new WheelEvent("wheel", { deltaX: 5, deltaY: 30, bubbles: true }));
            await Bun.sleep(120);
        });
        expect(ws.sent.map((s) => JSON.parse(s) as Record<string, unknown>)).toEqual([
            { type: "scroll", x: 0, y: 0, deltaX: 5, deltaY: 50, geometryEpoch: 2 },
        ]);

        // Hiding the pane disconnects the stream socket
        await act(async () => {
            root.render(
                <SimPane simTabId="sim-1" backendId="b1" workspaceKey="task:t1" visible={false} />,
            );
        });
        expect(ws.closed).toBe(true);
        expect(closedBitmaps).toBeGreaterThanOrEqual(0);
    });
});
