import {
    encodeSimFrame,
    type SimHardwareButton,
    type SimInputMessage,
    type SimStreamStateEvent,
} from "@taskflow/shared";
import type { ServerWebSocket } from "bun";
import type { SimTabService } from "./sim-tab-service";
import type { SimFrame } from "./types";

const MAX_BUFFERED_BYTES = 256 * 1024;
const WS_CLOSE_NOT_FOUND = 4404;

export interface SimSocketData {
    kind: "sim";
    tabId: string;
    connId: string;
}

export interface SimStreamGateway {
    open(ws: ServerWebSocket<SimSocketData>): void;
    message(ws: ServerWebSocket<SimSocketData>, raw: string | Buffer): void;
    drain(ws: ServerWebSocket<SimSocketData>): void;
    close(ws: ServerWebSocket<SimSocketData>): void;
}

interface ViewerState {
    ws: ServerWebSocket<SimSocketData>;
    tabId: string;
    unsubscribe: () => void;
    needsFlush: boolean;
    touchDown: { x: number; y: number; geometryEpoch: number } | null;
    heldKeys: Map<string, string>; // code -> key
}

const VALID_BUTTONS: ReadonlySet<string> = new Set<SimHardwareButton>([
    "home",
    "back",
    "lock",
    "volume-up",
    "volume-down",
    "app-switch",
]);

function isFiniteNumber(v: unknown): v is number {
    return typeof v === "number" && Number.isFinite(v);
}

export function parseSimInputMessage(raw: string): SimInputMessage | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return null;
    }
    if (!parsed || typeof parsed !== "object") return null;
    const obj = parsed as Record<string, unknown>;
    switch (obj.type) {
        case "touch": {
            if (
                (obj.action === "down" || obj.action === "move" || obj.action === "up") &&
                isFiniteNumber(obj.x) &&
                isFiniteNumber(obj.y) &&
                isFiniteNumber(obj.geometryEpoch)
            ) {
                return {
                    type: "touch",
                    action: obj.action,
                    x: obj.x,
                    y: obj.y,
                    geometryEpoch: Math.trunc(obj.geometryEpoch),
                };
            }
            return null;
        }
        case "scroll": {
            if (
                isFiniteNumber(obj.x) &&
                isFiniteNumber(obj.y) &&
                isFiniteNumber(obj.deltaX) &&
                isFiniteNumber(obj.deltaY) &&
                isFiniteNumber(obj.geometryEpoch)
            ) {
                return {
                    type: "scroll",
                    x: obj.x,
                    y: obj.y,
                    deltaX: obj.deltaX,
                    deltaY: obj.deltaY,
                    geometryEpoch: Math.trunc(obj.geometryEpoch),
                };
            }
            return null;
        }
        case "button": {
            if (typeof obj.button === "string" && VALID_BUTTONS.has(obj.button)) {
                return { type: "button", button: obj.button as SimHardwareButton };
            }
            return null;
        }
        case "key": {
            if (
                (obj.action === "down" || obj.action === "up") &&
                typeof obj.code === "string" &&
                obj.code.length > 0 &&
                typeof obj.key === "string" &&
                obj.key.length > 0
            ) {
                return { type: "key", action: obj.action, code: obj.code, key: obj.key };
            }
            return null;
        }
        case "text": {
            if (typeof obj.text === "string" && obj.text.length > 0 && obj.text.length <= 4096) {
                return { type: "text", text: obj.text };
            }
            return null;
        }
        case "rotate": {
            if (obj.direction === "left" || obj.direction === "right") {
                return { type: "rotate", direction: obj.direction };
            }
            return null;
        }
        default:
            return null;
    }
}

export function createSimStreamGateway(service: SimTabService): SimStreamGateway {
    const viewers = new Map<ServerWebSocket<SimSocketData>, ViewerState>();

    function sendFrameToViewer(viewer: ViewerState, frame: SimFrame): void {
        if (viewer.ws.getBufferedAmount() > MAX_BUFFERED_BYTES) {
            viewer.needsFlush = true;
            return;
        }
        viewer.needsFlush = false;
        const encoded = encodeSimFrame(
            {
                format: frame.format,
                rotation: frame.rotation,
                geometryEpoch: frame.geometryEpoch,
                width: frame.width,
                height: frame.height,
            },
            frame.data,
        );
        try {
            viewer.ws.sendBinary(encoded);
        } catch {
            // Socket closing
        }
    }

    function sendStateToViewer(viewer: ViewerState, event: SimStreamStateEvent): void {
        try {
            viewer.ws.sendText(JSON.stringify(event));
        } catch {
            // Socket closing
        }
    }

    function releaseHeldInputs(viewer: ViewerState): void {
        if (viewer.touchDown) {
            const held = viewer.touchDown;
            viewer.touchDown = null;
            void service
                .sendInput(viewer.tabId, {
                    type: "touch",
                    action: "up",
                    x: held.x,
                    y: held.y,
                    geometryEpoch: held.geometryEpoch,
                })
                .catch(() => {});
        }
        if (viewer.heldKeys.size > 0) {
            const keys = Array.from(viewer.heldKeys.entries());
            viewer.heldKeys.clear();
            for (const [code, key] of keys) {
                void service
                    .sendInput(viewer.tabId, { type: "key", action: "up", code, key })
                    .catch(() => {});
            }
        }
    }

    function cleanupViewer(ws: ServerWebSocket<SimSocketData>): void {
        const viewer = viewers.get(ws);
        if (!viewer) return;
        viewers.delete(ws);
        releaseHeldInputs(viewer);
        viewer.unsubscribe();
    }

    return {
        open(ws) {
            const { tabId } = ws.data;
            const stateEvent = service.getStateEvent(tabId);
            if (!stateEvent) {
                ws.close(WS_CLOSE_NOT_FOUND, "Simulator tab not found");
                return;
            }

            const viewer: ViewerState = {
                ws,
                tabId,
                unsubscribe: () => {},
                needsFlush: false,
                touchDown: null,
                heldKeys: new Map(),
            };

            const unsub = service.subscribeStream(tabId, {
                onFrame(frame) {
                    sendFrameToViewer(viewer, frame);
                },
                onState(ev) {
                    sendStateToViewer(viewer, ev);
                },
                onClosed() {
                    cleanupViewer(ws);
                    try {
                        ws.close(1000, "Simulator closed");
                    } catch {
                        // Already closed
                    }
                },
            });

            if (!unsub) {
                ws.close(WS_CLOSE_NOT_FOUND, "Simulator tab not found");
                return;
            }
            viewer.unsubscribe = unsub;
            viewers.set(ws, viewer);

            sendStateToViewer(viewer, stateEvent);
            const latest = service.getLatestFrame(tabId);
            if (latest) {
                sendFrameToViewer(viewer, latest);
            }
        },
        message(ws, raw) {
            const viewer = viewers.get(ws);
            if (!viewer) return;
            const text = typeof raw === "string" ? raw : raw.toString("utf-8");
            const msg = parseSimInputMessage(text);
            if (!msg) return;

            if (msg.type === "touch") {
                if (msg.action === "down" || msg.action === "move") {
                    viewer.touchDown = {
                        x: msg.x,
                        y: msg.y,
                        geometryEpoch: msg.geometryEpoch,
                    };
                } else {
                    viewer.touchDown = null;
                }
            } else if (msg.type === "key") {
                if (msg.action === "down") {
                    viewer.heldKeys.set(msg.code, msg.key);
                } else {
                    viewer.heldKeys.delete(msg.code);
                }
            }

            void service.sendInput(viewer.tabId, msg).catch(() => {});
        },
        drain(ws) {
            const viewer = viewers.get(ws);
            if (!viewer || !viewer.needsFlush) return;
            const latest = service.getLatestFrame(viewer.tabId);
            if (latest) {
                sendFrameToViewer(viewer, latest);
            } else {
                viewer.needsFlush = false;
            }
        },
        close(ws) {
            cleanupViewer(ws);
        },
    };
}
