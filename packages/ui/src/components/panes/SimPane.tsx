import { useCallback, useEffect, useRef, useState } from "react";
import {
    decodeSimFrame,
    SIM_FRAME_FORMAT_JPEG,
    type DecodedSimFrame,
    type SimHardwareButton,
    type SimInputMessage,
    type SimStreamStateEvent,
} from "@taskflow/shared";
import { Button } from "@/components/ui/button";
import { Toolbar } from "@/components/ui/toolbar";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { originFor, tokenFor } from "@/lib/connection-registry";
import { workspaceBackendId } from "@/hooks/useActiveWorkspace";
import { useSimTabStore } from "@/stores/sim-tab-store";
import { clientPointToNormalized, fitRect, simStreamWsUrl } from "./sim-geometry";

interface SimPaneProps {
    simTabId?: string;
    backendId?: string;
    workspaceKey: string;
    visible: boolean;
}

function isAppShortcut(e: React.KeyboardEvent<HTMLCanvasElement>): boolean {
    const mod = e.metaKey || e.ctrlKey;
    if (!mod) return false;
    const lower = e.key.toLowerCase();
    // Let Taskflow shortcuts and native clipboard paste (handled via onPaste) bubble cleanly.
    return (
        lower === "w" ||
        lower === "k" ||
        lower === "r" ||
        lower === "p" ||
        lower === "v" ||
        /^[1-9]$/.test(lower)
    );
}

export function SimPane({
    simTabId,
    backendId: explicitBackendId,
    workspaceKey,
    visible,
}: SimPaneProps) {
    const backendId = explicitBackendId ?? workspaceBackendId(workspaceKey);
    const tab = useSimTabStore((state) => {
        if (!simTabId || !backendId) return undefined;
        return state.byBackend[backendId]?.tabs.find((entry) => entry.id === simTabId);
    });

    const stageRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const wsRef = useRef<WebSocket | null>(null);
    const socketGenerationRef = useRef(0);

    const latestBitmapRef = useRef<ImageBitmap | null>(null);
    const pendingFrameRef = useRef<DecodedSimFrame | null>(null);

    const geometryEpochRef = useRef(0);
    const pointerDownRef = useRef(false);
    const activePointerIdRef = useRef<number | null>(null);
    const lastPointerPosRef = useRef<{ x: number; y: number }>({ x: 0.5, y: 0.5 });
    const heldKeysRef = useRef<Map<string, string>>(new Map());
    const wheelAccumRef = useRef<{ x: number; y: number; deltaX: number; deltaY: number } | null>(
        null,
    );
    const wheelTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const [frameSize, setFrameSize] = useState<{ width: number; height: number }>({
        width: tab?.width || 0,
        height: tab?.height || 0,
    });
    const [stageSize, setStageSize] = useState<{ width: number; height: number }>({
        width: 0,
        height: 0,
    });
    const [hasFrame, setHasFrame] = useState(false);
    const [streamState, setStreamState] = useState<SimStreamStateEvent | null>(null);
    const [copied, setCopied] = useState(false);

    const fitted = fitRect(
        stageSize.width,
        stageSize.height,
        frameSize.width || tab?.width || 440,
        frameSize.height || tab?.height || 960,
    );

    const sendInput = useCallback((msg: SimInputMessage) => {
        const ws = wsRef.current;
        if (!ws || ws.readyState !== WebSocket.OPEN) return;
        try {
            ws.send(JSON.stringify(msg));
        } catch {
            // Socket closing
        }
    }, []);

    const releaseLocalHeldInputs = useCallback(() => {
        if (pointerDownRef.current) {
            pointerDownRef.current = false;
            activePointerIdRef.current = null;
            sendInput({
                type: "touch",
                action: "up",
                x: lastPointerPosRef.current.x,
                y: lastPointerPosRef.current.y,
                geometryEpoch: geometryEpochRef.current,
            });
        }
        if (heldKeysRef.current.size > 0) {
            const entries = Array.from(heldKeysRef.current.entries());
            heldKeysRef.current.clear();
            for (const [code, key] of entries) {
                sendInput({ type: "key", action: "up", code, key });
            }
        }
    }, [sendInput]);

    const paintBitmap = useCallback((bitmap: ImageBitmap | null) => {
        const canvas = canvasRef.current;
        if (!canvas || !bitmap) return;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    }, []);

    const tabId = simTabId ? tab?.id : undefined;

    // Track stage container size for aspect-ratio fitting
    useEffect(() => {
        if (!tabId) return;
        const stage = stageRef.current;
        if (!stage) return;
        const measure = () => {
            const rect = stage.getBoundingClientRect();
            setStageSize((prev) =>
                prev.width === Math.floor(rect.width) && prev.height === Math.floor(rect.height)
                    ? prev
                    : { width: Math.floor(rect.width), height: Math.floor(rect.height) },
            );
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(stage);
        window.addEventListener("resize", measure);
        return () => {
            observer.disconnect();
            window.removeEventListener("resize", measure);
        };
    }, [tabId]);

    // Size canvas backing store with DPR and repaint the retained latest frame immediately
    // so resizing a split divider never blanks a static simulator screen.
    useEffect(() => {
        if (!tabId) return;
        const canvas = canvasRef.current;
        if (!canvas || fitted.width <= 0 || fitted.height <= 0) return;
        const dpr = Math.max(1, window.devicePixelRatio || 1);
        const backingW = Math.max(1, Math.round(fitted.width * dpr));
        const backingH = Math.max(1, Math.round(fitted.height * dpr));
        if (canvas.width !== backingW || canvas.height !== backingH) {
            canvas.width = backingW;
            canvas.height = backingH;
        }
        paintBitmap(latestBitmapRef.current);
    }, [tabId, fitted.width, fitted.height, paintBitmap]);

    // Dispose retained bitmap and wheel timer on unmount
    useEffect(() => {
        return () => {
            if (wheelTimerRef.current) {
                clearTimeout(wheelTimerRef.current);
                wheelTimerRef.current = null;
            }
            wheelAccumRef.current = null;
            latestBitmapRef.current?.close();
            latestBitmapRef.current = null;
        };
    }, []);

    // Connect stream WebSocket while visible and tab exists
    useEffect(() => {
        if (!visible || !simTabId || !backendId || !tabId) {
            releaseLocalHeldInputs();
            socketGenerationRef.current++;
            const existing = wsRef.current;
            wsRef.current = null;
            existing?.close();
            return;
        }

        let disposed = false;
        let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
        let attempt = 0;
        const generationRef = socketGenerationRef;

        const createDrainDecodeQueue = (generation: number) => {
            let decoding = false;
            return async () => {
                if (decoding) return;
                decoding = true;
                try {
                    while (
                        !disposed &&
                        generation === generationRef.current &&
                        pendingFrameRef.current
                    ) {
                        const frame = pendingFrameRef.current;
                        pendingFrameRef.current = null;
                        const mime =
                            frame.format === SIM_FRAME_FORMAT_JPEG ? "image/jpeg" : "image/png";
                        const copy = new Uint8Array(frame.payload.byteLength);
                        copy.set(frame.payload);
                        const blob = new Blob([copy], { type: mime });
                        let bitmap: ImageBitmap;
                        try {
                            bitmap = await createImageBitmap(blob);
                        } catch {
                            continue;
                        }
                        if (disposed || generation !== generationRef.current) {
                            bitmap.close();
                            return;
                        }
                        latestBitmapRef.current?.close();
                        latestBitmapRef.current = bitmap;
                        geometryEpochRef.current = frame.geometryEpoch;
                        setFrameSize((prev) =>
                            prev.width === frame.width && prev.height === frame.height
                                ? prev
                                : { width: frame.width, height: frame.height },
                        );
                        setHasFrame(true);
                        paintBitmap(bitmap);
                    }
                } finally {
                    decoding = false;
                }
            };
        };

        let activeWs: WebSocket | null = null;
        const connect = () => {
            if (disposed) return;
            // Resolve current origin and token per attempt so SSH tunnel recovery
            // or token refresh reconnects to the updated endpoint.
            const origin = originFor(backendId);
            if (!origin) {
                const delay = Math.min(3000, 300 * 2 ** Math.min(attempt++, 4));
                reconnectTimer = setTimeout(connect, delay);
                return;
            }
            const token = tokenFor(backendId);
            const url = simStreamWsUrl(origin, simTabId);
            const protocols = token ? ["taskflow", `taskflow.auth.${token}`] : ["taskflow"];
            const generation = ++socketGenerationRef.current;
            pendingFrameRef.current = null;
            const drainDecodeQueue = createDrainDecodeQueue(generation);
            const ws = new WebSocket(url, protocols);
            ws.binaryType = "arraybuffer";
            activeWs = ws;
            wsRef.current = ws;

            ws.addEventListener("open", () => {
                if (disposed || generation !== socketGenerationRef.current) return;
                attempt = 0;
            });

            ws.addEventListener("message", (event) => {
                if (disposed || generation !== socketGenerationRef.current) return;
                if (typeof event.data === "string") {
                    try {
                        const parsed = JSON.parse(event.data) as SimStreamStateEvent;
                        if (parsed && parsed.type === "state") {
                            setStreamState(parsed);
                            // Keep geometryEpochRef bound to the bitmap actually painted on screen;
                            // only seed frameSize before the first bitmap arrives.
                            if (!latestBitmapRef.current && parsed.width > 0 && parsed.height > 0) {
                                geometryEpochRef.current = parsed.geometryEpoch;
                                setFrameSize((prev) =>
                                    prev.width === parsed.width && prev.height === parsed.height
                                        ? prev
                                        : { width: parsed.width, height: parsed.height },
                                );
                            }
                        }
                    } catch {
                        // Ignore malformed state frame
                    }
                    return;
                }
                if (event.data instanceof ArrayBuffer) {
                    const decoded = decodeSimFrame(new Uint8Array(event.data));
                    if (!decoded) return;
                    pendingFrameRef.current = decoded;
                    void drainDecodeQueue();
                }
            });

            ws.addEventListener("close", (ev) => {
                if (wsRef.current === ws) wsRef.current = null;
                if (disposed || generation !== socketGenerationRef.current) return;
                // 4404 or 1000 means the tab was intentionally closed on the backend
                if (ev.code === 4404 || ev.code === 1000) return;
                const delay = Math.min(3000, 300 * 2 ** Math.min(attempt++, 4));
                reconnectTimer = setTimeout(connect, delay);
            });
        };

        connect();

        return () => {
            disposed = true;
            if (reconnectTimer) clearTimeout(reconnectTimer);
            releaseLocalHeldInputs();
            generationRef.current++;
            pendingFrameRef.current = null;
            if (wsRef.current === activeWs) wsRef.current = null;
            activeWs?.close();
        };
    }, [visible, simTabId, backendId, tabId, paintBitmap, releaseLocalHeldInputs]);

    if (!simTabId || !tab) {
        return (
            <div className="text-muted-foreground flex flex-1 items-center justify-center p-4 text-sm">
                Simulator tab is no longer active.
            </div>
        );
    }

    const effectiveState = streamState?.state ?? tab.state;
    const effectiveError = streamState?.error ?? tab.error;
    const displayDeviceId = streamState?.deviceId || tab.deviceId;
    const isAndroid = tab.platform === "android";

    const handleCopyDeviceId = () => {
        if (!displayDeviceId) return;
        void navigator.clipboard?.writeText(displayDeviceId).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        });
    };

    const pressButton = (button: SimHardwareButton) => {
        sendInput({ type: "button", button });
    };

    const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
        if (e.button !== 0) return;
        const canvas = canvasRef.current;
        if (!canvas) return;
        canvas.focus();
        try {
            canvas.setPointerCapture(e.pointerId);
        } catch {
            // Synthetic test events may lack active pointer capture
        }
        const pt = clientPointToNormalized(e.clientX, e.clientY, canvas.getBoundingClientRect());
        pointerDownRef.current = true;
        activePointerIdRef.current = e.pointerId;
        lastPointerPosRef.current = pt;
        sendInput({
            type: "touch",
            action: "down",
            x: pt.x,
            y: pt.y,
            geometryEpoch: geometryEpochRef.current,
        });
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
        if (!pointerDownRef.current || activePointerIdRef.current !== e.pointerId) return;
        const canvas = canvasRef.current;
        if (!canvas) return;
        const pt = clientPointToNormalized(e.clientX, e.clientY, canvas.getBoundingClientRect());
        lastPointerPosRef.current = pt;
        sendInput({
            type: "touch",
            action: "move",
            x: pt.x,
            y: pt.y,
            geometryEpoch: geometryEpochRef.current,
        });
    };

    const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
        if (!pointerDownRef.current || activePointerIdRef.current !== e.pointerId) return;
        const canvas = canvasRef.current;
        if (canvas) {
            try {
                canvas.releasePointerCapture(e.pointerId);
            } catch {
                // Ignore
            }
        }
        const pt = canvas
            ? clientPointToNormalized(e.clientX, e.clientY, canvas.getBoundingClientRect())
            : lastPointerPosRef.current;
        pointerDownRef.current = false;
        activePointerIdRef.current = null;
        lastPointerPosRef.current = pt;
        sendInput({
            type: "touch",
            action: "up",
            x: pt.x,
            y: pt.y,
            geometryEpoch: geometryEpochRef.current,
        });
    };

    const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        e.preventDefault();
        const pt = clientPointToNormalized(e.clientX, e.clientY, canvas.getBoundingClientRect());
        const acc = wheelAccumRef.current;
        if (acc) {
            acc.x = pt.x;
            acc.y = pt.y;
            acc.deltaX += e.deltaX;
            acc.deltaY += e.deltaY;
        } else {
            wheelAccumRef.current = { x: pt.x, y: pt.y, deltaX: e.deltaX, deltaY: e.deltaY };
        }
        if (!wheelTimerRef.current) {
            wheelTimerRef.current = setTimeout(() => {
                wheelTimerRef.current = null;
                const pending = wheelAccumRef.current;
                wheelAccumRef.current = null;
                if (!pending) return;
                sendInput({
                    type: "scroll",
                    x: pending.x,
                    y: pending.y,
                    deltaX: pending.deltaX,
                    deltaY: pending.deltaY,
                    geometryEpoch: geometryEpochRef.current,
                });
            }, 90);
        }
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
        if (isAppShortcut(e)) return;
        e.preventDefault();
        if (!e.repeat) {
            heldKeysRef.current.set(e.code, e.key);
        }
        sendInput({ type: "key", action: "down", code: e.code, key: e.key });
    };

    const handleKeyUp = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
        if (!heldKeysRef.current.has(e.code)) return;
        e.preventDefault();
        heldKeysRef.current.delete(e.code);
        sendInput({ type: "key", action: "up", code: e.code, key: e.key });
    };

    const handlePaste = (e: React.ClipboardEvent<HTMLCanvasElement>) => {
        const text = e.clipboardData?.getData("text");
        if (!text) return;
        e.preventDefault();
        sendInput({ type: "text", text });
    };

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <Toolbar className="justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                    <span className="bg-muted text-muted-foreground rounded px-1.5 py-0.5 text-[11px] font-medium uppercase">
                        {tab.platform}
                    </span>
                    <span className="truncate text-xs font-medium">{tab.deviceName}</span>
                    {displayDeviceId && (
                        <Button
                            variant="ghost"
                            size="xs"
                            className="text-ansi-comment h-5 px-1.5 font-mono"
                            tooltip={copied ? "Copied" : "Copy device ID"}
                            tooltipSide="bottom"
                            onClick={handleCopyDeviceId}>
                            {copied ? "Copied" : displayDeviceId}
                        </Button>
                    )}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                    {isAndroid && (
                        <Button
                            variant="ghost"
                            size="xs"
                            aria-label="Back"
                            tooltip="Back"
                            tooltipSide="bottom"
                            onClick={() => pressButton("back")}>
                            <PenIcon name="arrow" turn="left" className="h-3.5 w-3.5" />
                        </Button>
                    )}
                    <Button
                        variant="ghost"
                        size="xs"
                        aria-label="Home"
                        tooltip="Home"
                        tooltipSide="bottom"
                        onClick={() => pressButton("home")}>
                        Home
                    </Button>
                    {isAndroid && (
                        <Button
                            variant="ghost"
                            size="xs"
                            aria-label="App Switcher"
                            tooltip="App Switcher"
                            tooltipSide="bottom"
                            onClick={() => pressButton("app-switch")}>
                            Apps
                        </Button>
                    )}
                    <Button
                        variant="ghost"
                        size="xs"
                        aria-label="Lock"
                        tooltip="Lock / Power"
                        tooltipSide="bottom"
                        onClick={() => pressButton("lock")}>
                        Lock
                    </Button>
                    {isAndroid && (
                        <>
                            <Button
                                variant="ghost"
                                size="xs"
                                aria-label="Rotate left"
                                tooltip="Rotate left"
                                tooltipSide="bottom"
                                onClick={() => sendInput({ type: "rotate", direction: "left" })}>
                                ↺
                            </Button>
                            <Button
                                variant="ghost"
                                size="xs"
                                aria-label="Rotate right"
                                tooltip="Rotate right"
                                tooltipSide="bottom"
                                onClick={() => sendInput({ type: "rotate", direction: "right" })}>
                                ↻
                            </Button>
                        </>
                    )}
                </div>
            </Toolbar>

            <div
                ref={stageRef}
                className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black/90 p-2 select-none">
                <canvas
                    ref={canvasRef}
                    tabIndex={0}
                    aria-label={`${tab.deviceName} simulator screen`}
                    style={{
                        width: fitted.width > 0 ? `${fitted.width}px` : undefined,
                        height: fitted.height > 0 ? `${fitted.height}px` : undefined,
                    }}
                    className="touch-none rounded-lg bg-black shadow-lg outline-none focus-visible:ring-1 focus-visible:ring-white/30"
                    onPointerDown={handlePointerDown}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerUp}
                    onPointerCancel={handlePointerUp}
                    onWheel={handleWheel}
                    onKeyDown={handleKeyDown}
                    onKeyUp={handleKeyUp}
                    onPaste={handlePaste}
                    onBlur={releaseLocalHeldInputs}
                />

                {!hasFrame && effectiveState === "booting" && (
                    <div className="bg-background/85 text-foreground pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 text-sm">
                        <div className="border-primary h-5 w-5 animate-spin rounded-full border-2 border-t-transparent" />
                        <span>Booting {tab.deviceName}…</span>
                    </div>
                )}

                {effectiveState === "error" && (
                    <div className="bg-background/90 text-destructive absolute inset-0 flex flex-col items-center justify-center gap-1 p-6 text-center text-sm">
                        <span className="font-medium">Simulator error</span>
                        <span className="text-muted-foreground max-w-md text-xs">
                            {effectiveError || "The simulator stream disconnected."}
                        </span>
                    </div>
                )}
            </div>
        </div>
    );
}
