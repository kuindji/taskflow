import type { SimRotation } from "@taskflow/shared";
import http2 from "node:http2";

// MARK: - Minimal Protobuf Wire Codec for android.emulation.control.EmulatorController

export function encodeVarint(n: number): number[] {
    const out: number[] = [];
    // Handle signed 32-bit integers as two's complement 64-bit varints if negative
    let v = BigInt(Math.trunc(n));
    if (v < 0n) v = BigInt.asUintN(64, v);
    while (v >= 0x80n) {
        out.push(Number((v & 0x7fn) | 0x80n));
        v >>= 7n;
    }
    out.push(Number(v));
    return out;
}

function encodeFieldVarint(field: number, value: number): number[] {
    if (value === 0) return [];
    return [...encodeVarint((field << 3) | 0), ...encodeVarint(value)];
}

function encodeFieldBytes(field: number, bytes: Uint8Array): number[] {
    if (bytes.byteLength === 0) return [];
    return [...encodeVarint((field << 3) | 2), ...encodeVarint(bytes.byteLength), ...bytes];
}

function encodeFieldString(field: number, value: string): number[] {
    if (value.length === 0) return [];
    return encodeFieldBytes(field, new TextEncoder().encode(value));
}

export function encodeImageFormat(width: number, height: number): Uint8Array {
    // format = 0 (PNG, proto3 default omitted), width = 3, height = 4
    return new Uint8Array([...encodeFieldVarint(3, width), ...encodeFieldVarint(4, height)]);
}

export function encodeTouchEvent(
    touches: readonly { x: number; y: number; identifier: number; pressure: number }[],
    display = 0,
): Uint8Array {
    const out: number[] = [];
    for (const t of touches) {
        const touchMsg = new Uint8Array([
            ...encodeFieldVarint(1, t.x),
            ...encodeFieldVarint(2, t.y),
            ...encodeFieldVarint(3, t.identifier),
            ...encodeFieldVarint(4, t.pressure),
        ]);
        // Always include the repeated Touch message even when all fields are 0 (e.g. x=0,y=0,id=0,pressure=0)
        out.push(...encodeVarint((1 << 3) | 2), ...encodeVarint(touchMsg.byteLength), ...touchMsg);
    }
    if (display !== 0) out.push(...encodeFieldVarint(2, display));
    return new Uint8Array(out);
}

export type AndroidKeyEventType = 0 | 1 | 2; // 0 = keydown, 1 = keyup, 2 = keypress

export function encodeKeyboardEvent(input: {
    eventType?: AndroidKeyEventType;
    key?: string;
    text?: string;
    keyCode?: number;
    codeType?: number;
}): Uint8Array {
    return new Uint8Array([
        ...encodeFieldVarint(1, input.codeType ?? 0),
        ...encodeFieldVarint(2, input.eventType ?? 0),
        ...encodeFieldVarint(3, input.keyCode ?? 0),
        ...encodeFieldString(4, input.key ?? ""),
        ...encodeFieldString(5, input.text ?? ""),
    ]);
}

export function encodePhysicalRotation(degrees: number): Uint8Array {
    // PhysicalModelValue { target = 1 (ROTATION), value = ParameterValue { data = [0, 0, degrees] (packed float32) } }
    const floats = new Uint8Array(12);
    const dv = new DataView(floats.buffer);
    dv.setFloat32(0, 0, true);
    dv.setFloat32(4, 0, true);
    dv.setFloat32(8, degrees, true);
    const paramValue = new Uint8Array(encodeFieldBytes(1, floats));
    return new Uint8Array([...encodeFieldVarint(1, 1), ...encodeFieldBytes(3, paramValue)]);
}

export function encodeVmRunState(state: number): Uint8Array {
    return new Uint8Array(encodeFieldVarint(1, state));
}

export type ProtobufFieldValue = number | Uint8Array;

export function decodeProtobufFields(buf: Uint8Array): Map<number, ProtobufFieldValue[]> {
    const map = new Map<number, ProtobufFieldValue[]>();
    let offset = 0;

    function readVarint(): number {
        let result = 0n;
        let shift = 0n;
        while (offset < buf.byteLength) {
            const b = BigInt(buf[offset++]);
            result |= (b & 0x7fn) << shift;
            if ((b & 0x80n) === 0n) break;
            shift += 7n;
        }
        return Number(result);
    }

    while (offset < buf.byteLength) {
        const tag = readVarint();
        const field = tag >>> 3;
        const wire = tag & 7;
        let val: ProtobufFieldValue;
        if (wire === 0) {
            val = readVarint();
        } else if (wire === 2) {
            const len = readVarint();
            if (offset + len > buf.byteLength) break;
            val = buf.subarray(offset, offset + len);
            offset += len;
        } else if (wire === 1) {
            offset += 8;
            continue;
        } else if (wire === 5) {
            offset += 4;
            continue;
        } else {
            break;
        }
        const list = map.get(field) ?? [];
        list.push(val);
        map.set(field, list);
    }
    return map;
}

export interface AndroidStatus {
    version: string;
    booted: boolean;
    lcdWidth: number;
    lcdHeight: number;
}

export function decodeEmulatorStatus(buf: Uint8Array): AndroidStatus {
    const decoder = new TextDecoder();
    const fields = decodeProtobufFields(buf);
    const rawVersion = fields.get(1)?.[0];
    const version = rawVersion instanceof Uint8Array ? decoder.decode(rawVersion) : "";
    const booted = fields.get(3)?.[0] === 1;
    let lcdWidth = 0;
    let lcdHeight = 0;

    const hwConfigBytes = fields.get(5)?.[0];
    if (hwConfigBytes instanceof Uint8Array) {
        const entryList = decodeProtobufFields(hwConfigBytes);
        const entries = entryList.get(1) ?? [];
        for (const rawEntry of entries) {
            if (!(rawEntry instanceof Uint8Array)) continue;
            const entry = decodeProtobufFields(rawEntry);
            const kBytes = entry.get(1)?.[0];
            const vBytes = entry.get(2)?.[0];
            if (!(kBytes instanceof Uint8Array) || !(vBytes instanceof Uint8Array)) continue;
            const key = decoder.decode(kBytes);
            const val = decoder.decode(vBytes);
            if (key === "hw.lcd.width") lcdWidth = Number.parseInt(val, 10) || 0;
            if (key === "hw.lcd.height") lcdHeight = Number.parseInt(val, 10) || 0;
        }
    }
    return { version, booted, lcdWidth, lcdHeight };
}

export interface AndroidScreenshotFrame {
    width: number;
    height: number;
    rotation: SimRotation;
    png: Uint8Array;
}

function toSimRotation(val: unknown): SimRotation {
    if (val === 1 || val === 2 || val === 3) return val;
    return 0;
}

export function decodeScreenshotImage(buf: Uint8Array): AndroidScreenshotFrame {
    const fields = decodeProtobufFields(buf);
    const fmtBytes = fields.get(1)?.[0];
    let width = 0;
    let height = 0;
    let rotation: SimRotation = 0;
    if (fmtBytes instanceof Uint8Array) {
        const fmt = decodeProtobufFields(fmtBytes);
        const rotBytes = fmt.get(2)?.[0];
        if (rotBytes instanceof Uint8Array) {
            const rotFields = decodeProtobufFields(rotBytes);
            rotation = toSimRotation(rotFields.get(1)?.[0]);
        }
        const w = fmt.get(3)?.[0];
        const h = fmt.get(4)?.[0];
        if (typeof w === "number") width = w;
        if (typeof h === "number") height = h;
    }
    const pngRaw = fields.get(4)?.[0];
    const png = pngRaw instanceof Uint8Array ? new Uint8Array(pngRaw) : new Uint8Array(0);
    return { width, height, rotation, png };
}

// MARK: - gRPC Framing & HTTP/2 Client

export function wrapGrpcFrame(payload: Uint8Array): Buffer {
    const frame = Buffer.alloc(5 + payload.byteLength);
    frame[0] = 0;
    frame.writeUInt32BE(payload.byteLength, 1);
    frame.set(payload, 5);
    return frame;
}

export class GrpcError extends Error {
    constructor(
        public readonly code: number,
        message: string,
    ) {
        super(`gRPC error ${code}: ${message}`);
        this.name = "GrpcError";
    }
}

export interface AndroidGrpcClient {
    getStatus(timeoutMs?: number): Promise<AndroidStatus>;
    getScreenshot(width: number, height: number, timeoutMs?: number): Promise<AndroidScreenshotFrame>;
    streamScreenshot(
        width: number,
        height: number,
        onFrame: (frame: AndroidScreenshotFrame) => void,
        onEnd: (error?: Error) => void,
    ): () => void;
    sendTouch(
        touches: readonly { x: number; y: number; identifier: number; pressure: number }[],
        timeoutMs?: number,
    ): Promise<void>;
    sendKey(
        input: { eventType?: AndroidKeyEventType; key?: string; text?: string },
        timeoutMs?: number,
    ): Promise<void>;
    setRotation(degrees: number, timeoutMs?: number): Promise<void>;
    shutdownVm(timeoutMs?: number): Promise<void>;
    close(): void;
}

export function createAndroidGrpcClient(port: number, token: string): AndroidGrpcClient {
    const session = http2.connect(`http://127.0.0.1:${port}`);
    let closed = false;

    session.on("error", () => {
        // Individual streams surface errors cleanly
    });

    function headers(method: string): http2.OutgoingHttpHeaders {
        const hdrs: http2.OutgoingHttpHeaders = {
            ":method": "POST",
            ":path": `/android.emulation.control.EmulatorController/${method}`,
            "content-type": "application/grpc",
            te: "trailers",
        };
        if (token) {
            hdrs.authorization = `Bearer ${token}`;
        }
        return hdrs;
    }

    function callUnary(
        method: string,
        payload: Uint8Array,
        timeoutMs = 5000,
    ): Promise<Uint8Array> {
        if (closed || session.destroyed) {
            return Promise.reject(new Error("Android gRPC client is closed"));
        }
        return new Promise((resolve, reject) => {
            let settled = false;
            const req = session.request(headers(method));
            const chunks: Buffer[] = [];
            let grpcStatus = 0;
            let grpcMessage = "";

            const timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                try {
                    req.close(http2.constants.NGHTTP2_CANCEL);
                } catch {
                    // Ignore
                }
                reject(new Error(`gRPC ${method} timed out after ${timeoutMs}ms`));
            }, timeoutMs);
            timer.unref?.();

            const parseStatusHeaders = (hdrs: http2.IncomingHttpHeaders) => {
                const rawStatus = hdrs["grpc-status"];
                if (rawStatus !== undefined) {
                    const parsed = Number.parseInt(
                        Array.isArray(rawStatus) ? (rawStatus[0] ?? "") : rawStatus,
                        10,
                    );
                    if (!Number.isNaN(parsed)) grpcStatus = parsed;
                }
                const rawMsg = hdrs["grpc-message"];
                if (rawMsg !== undefined) {
                    const s = Array.isArray(rawMsg) ? (rawMsg[0] ?? "") : rawMsg;
                    try {
                        grpcMessage = decodeURIComponent(s);
                    } catch {
                        grpcMessage = s;
                    }
                }
            };

            req.on("response", (hdrs: http2.IncomingHttpHeaders) => parseStatusHeaders(hdrs));
            req.on("trailers", (hdrs: http2.IncomingHttpHeaders) => parseStatusHeaders(hdrs));
            req.on("data", (chunk: Buffer) => chunks.push(chunk));
            req.on("end", () => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (grpcStatus !== 0) {
                    reject(new GrpcError(grpcStatus, grpcMessage || `status ${grpcStatus}`));
                    return;
                }
                const full = Buffer.concat(chunks);
                if (full.byteLength < 5) {
                    resolve(new Uint8Array(0));
                    return;
                }
                const len = full.readUInt32BE(1);
                if (full.byteLength < 5 + len) {
                    reject(new Error(`Truncated gRPC response for ${method}`));
                    return;
                }
                resolve(new Uint8Array(full.subarray(5, 5 + len)));
            });
            req.on("error", (err: unknown) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                reject(err instanceof Error ? err : new Error(String(err)));
            });

            req.end(wrapGrpcFrame(payload));
        });
    }

    return {
        async getStatus(timeoutMs = 5000): Promise<AndroidStatus> {
            const bytes = await callUnary("getStatus", new Uint8Array(0), timeoutMs);
            return decodeEmulatorStatus(bytes);
        },
        async getScreenshot(width: number, height: number, timeoutMs = 5000): Promise<AndroidScreenshotFrame> {
            const bytes = await callUnary("getScreenshot", encodeImageFormat(width, height), timeoutMs);
            return decodeScreenshotImage(bytes);
        },
        streamScreenshot(width, height, onFrame, onEnd) {
            if (closed || session.destroyed) {
                onEnd(new Error("Android gRPC client is closed"));
                return () => {};
            }
            const req = session.request(headers("streamScreenshot"));
            let acc: Buffer = Buffer.alloc(0);
            let ended = false;
            let grpcStatus = 0;
            let grpcMessage = "";

            const finish = (err?: Error) => {
                if (ended) return;
                ended = true;
                onEnd(err);
            };

            const parseStatusHeaders = (hdrs: http2.IncomingHttpHeaders) => {
                const rawStatus = hdrs["grpc-status"];
                if (rawStatus !== undefined) {
                    const parsed = Number.parseInt(
                        Array.isArray(rawStatus) ? (rawStatus[0] ?? "") : rawStatus,
                        10,
                    );
                    if (!Number.isNaN(parsed)) grpcStatus = parsed;
                }
                const rawMsg = hdrs["grpc-message"];
                if (rawMsg !== undefined) {
                    const s = Array.isArray(rawMsg) ? (rawMsg[0] ?? "") : rawMsg;
                    try {
                        grpcMessage = decodeURIComponent(s);
                    } catch {
                        grpcMessage = s;
                    }
                }
            };

            req.on("response", (hdrs: http2.IncomingHttpHeaders) => parseStatusHeaders(hdrs));
            req.on("trailers", (hdrs: http2.IncomingHttpHeaders) => parseStatusHeaders(hdrs));
            req.on("data", (chunk: Buffer) => {
                if (ended) return;
                acc = acc.byteLength === 0 ? chunk : Buffer.concat([acc, chunk]);
                while (acc.byteLength >= 5) {
                    const len = acc.readUInt32BE(1);
                    if (acc.byteLength < 5 + len) break;
                    const msg = acc.subarray(5, 5 + len);
                    acc = acc.subarray(5 + len);
                    const frame = decodeScreenshotImage(msg);
                    if (frame.png.byteLength > 0) {
                        onFrame(frame);
                    }
                }
            });
            req.on("end", () => {
                if (grpcStatus !== 0) {
                    finish(new GrpcError(grpcStatus, grpcMessage || `status ${grpcStatus}`));
                } else {
                    finish();
                }
            });
            req.on("error", (err) => finish(err instanceof Error ? err : new Error(String(err))));
            req.end(wrapGrpcFrame(encodeImageFormat(width, height)));

            return () => {
                ended = true;
                try {
                    req.close(http2.constants.NGHTTP2_CANCEL);
                } catch {
                    // Ignore
                }
            };
        },
        async sendTouch(touches, timeoutMs = 3000) {
            await callUnary("sendTouch", encodeTouchEvent(touches), timeoutMs);
        },
        async sendKey(input, timeoutMs = 3000) {
            await callUnary("sendKey", encodeKeyboardEvent(input), timeoutMs);
        },
        async setRotation(degrees, timeoutMs = 3000) {
            await callUnary("setPhysicalModel", encodePhysicalRotation(degrees), timeoutMs);
        },
        async shutdownVm(timeoutMs = 1500) {
            await callUnary("setVmState", encodeVmRunState(5), timeoutMs);
        },
        close() {
            if (closed) return;
            closed = true;
            try {
                session.close();
            } catch {
                // Ignore
            }
        },
    };
}
