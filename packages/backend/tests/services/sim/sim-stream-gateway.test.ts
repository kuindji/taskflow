import { describe, expect, test } from "bun:test";
import {
    decodeSimFrame,
    SIM_FRAME_FORMAT_JPEG,
    type SimInputMessage,
    type SimStreamStateEvent,
} from "@taskflow/shared";
import type { ServerWebSocket } from "bun";
import {
    createSimStreamGateway,
    parseSimInputMessage,
    type SimSocketData,
} from "../../../src/services/sim/sim-stream-gateway";
import type { SimStreamSubscriber, SimTabService } from "../../../src/services/sim/sim-tab-service";
import type { SimFrame } from "../../../src/services/sim/types";

function makeFakeWs(tabId: string) {
    const texts: string[] = [];
    const binaries: Uint8Array[] = [];
    const closes: { code?: number; reason?: string }[] = [];
    let buffered = 0;

    const ws = {
        data: { kind: "sim", tabId, connId: "c1" } as SimSocketData,
        sendText(text: string) {
            texts.push(text);
            return text.length;
        },
        sendBinary(data: Uint8Array) {
            binaries.push(new Uint8Array(data));
            return data.byteLength;
        },
        getBufferedAmount() {
            return buffered;
        },
        close(code?: number, reason?: string) {
            closes.push({ code, reason });
        },
    } as unknown as ServerWebSocket<SimSocketData>;

    return {
        ws,
        texts,
        binaries,
        closes,
        setBuffered(n: number) {
            buffered = n;
        },
    };
}

describe("SimStreamGateway", () => {
    test("replays state + cached frame on open, skips under backpressure, flushes latest on drain, and releases held inputs on close", () => {
        let subscriber: SimStreamSubscriber | null = null;
        let latestFrame: SimFrame | null = {
            format: SIM_FRAME_FORMAT_JPEG,
            rotation: 0,
            geometryEpoch: 1,
            width: 440,
            height: 960,
            data: new Uint8Array([1, 2, 3]),
        };
        const sentInputs: SimInputMessage[] = [];
        const stateEvent: SimStreamStateEvent = {
            type: "state",
            state: "ready",
            width: 440,
            height: 960,
            rotation: 0,
            geometryEpoch: 1,
            deviceId: "UDID-1",
        };

        const fakeService = {
            getStateEvent: (id: string) => (id === "tab-1" ? stateEvent : null),
            getLatestFrame: () => latestFrame,
            subscribeStream: (id: string, sub: SimStreamSubscriber) => {
                if (id !== "tab-1") return null;
                subscriber = sub;
                return () => {
                    subscriber = null;
                };
            },
            sendInput: async (_id: string, msg: SimInputMessage) => {
                sentInputs.push(msg);
            },
        } as unknown as SimTabService;

        const gateway = createSimStreamGateway(fakeService);

        // Unknown tab closes with 4404
        const bad = makeFakeWs("missing");
        gateway.open(bad.ws);
        expect(bad.closes[0]?.code).toBe(4404);

        // Valid tab receives state + cached frame immediately
        const viewer = makeFakeWs("tab-1");
        gateway.open(viewer.ws);
        expect(viewer.texts).toHaveLength(1);
        expect(JSON.parse(viewer.texts[0])).toEqual(stateEvent);
        expect(viewer.binaries).toHaveLength(1);
        expect(Array.from(decodeSimFrame(viewer.binaries[0])?.payload ?? [])).toEqual([1, 2, 3]);

        // Backpressure skips sending, then drain flushes the latest frame
        viewer.setBuffered(512 * 1024);
        latestFrame = {
            format: SIM_FRAME_FORMAT_JPEG,
            rotation: 0,
            geometryEpoch: 1,
            width: 440,
            height: 960,
            data: new Uint8Array([9, 9, 9]),
        };
        subscriber!.onFrame(latestFrame);
        expect(viewer.binaries).toHaveLength(1);

        viewer.setBuffered(0);
        gateway.drain(viewer.ws);
        expect(viewer.binaries).toHaveLength(2);
        expect(Array.from(decodeSimFrame(viewer.binaries[1])?.payload ?? [])).toEqual([9, 9, 9]);

        // Viewer holds touch + Shift key, then disconnects -> gateway synthesizes releases
        gateway.message(
            viewer.ws,
            JSON.stringify({ type: "touch", action: "down", x: 0.4, y: 0.6, geometryEpoch: 1 }),
        );
        gateway.message(
            viewer.ws,
            JSON.stringify({ type: "key", action: "down", code: "ShiftLeft", key: "Shift" }),
        );
        gateway.close(viewer.ws);

        expect(sentInputs).toEqual([
            { type: "touch", action: "down", x: 0.4, y: 0.6, geometryEpoch: 1 },
            { type: "key", action: "down", code: "ShiftLeft", key: "Shift" },
            { type: "touch", action: "up", x: 0.4, y: 0.6, geometryEpoch: 1 },
            { type: "key", action: "up", code: "ShiftLeft", key: "Shift" },
        ]);
    });

    test("parseSimInputMessage validates malformed payloads strictly", () => {
        expect(parseSimInputMessage("not json")).toBeNull();
        expect(parseSimInputMessage(JSON.stringify({ type: "touch", action: "down", x: "bad", y: 0, geometryEpoch: 1 }))).toBeNull();
        expect(parseSimInputMessage(JSON.stringify({ type: "button", button: "invalid" }))).toBeNull();
        expect(parseSimInputMessage(JSON.stringify({ type: "button", button: "home" }))).toEqual({
            type: "button",
            button: "home",
        });
    });
});
