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

export function encodeMouseEvent(input: {
    x: number;
    y: number;
    buttons: number;
    display?: number;
}): Uint8Array {
    return new Uint8Array([
        ...encodeFieldVarint(1, input.x),
        ...encodeFieldVarint(2, input.y),
        ...encodeFieldVarint(3, input.buttons),
        ...encodeFieldVarint(4, input.display ?? 0),
    ]);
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
    getScreenshot(
        width: number,
        height: number,
        timeoutMs?: number,
    ): Promise<AndroidScreenshotFrame>;
    streamScreenshot(
        width: number,
        height: number,
        onFrame: (frame: AndroidScreenshotFrame) => void,
        onEnd: (error?: Error) => void,
    ): () => void;
    sendMouse(
        input: { x: number; y: number; buttons: number; display?: number },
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

    const MAX_GRPC_FRAME_BYTES = 32 * 1024 * 1024;
    const activeAbort = new Set<(err: Error) => void>();
    session.unref?.();
    const failActive = (err: Error) => {
        for (const abort of [...activeAbort]) {
            abort(err);
        }
    };
    session.on("close", () => {
        failActive(new Error("Android gRPC HTTP/2 session closed"));
    });
    session.on("error", (err: unknown) => {
        failActive(err instanceof Error ? err : new Error(String(err)));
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

    function callUnary(method: string, payload: Uint8Array, timeoutMs = 5000): Promise<Uint8Array> {
        if (closed || session.destroyed || session.closed) {
            return Promise.reject(new Error("Android gRPC client is closed"));
        }
        return new Promise((resolve, reject) => {
            let settled = false;
            const req = session.request(headers(method));
            const chunks: Buffer[] = [];
            let grpcStatus = 0;
            let grpcMessage = "";

            const settle = (fn: () => void) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                activeAbort.delete(onSessionAbort);
                fn();
            };
            const onSessionAbort = (err: Error) => {
                settle(() => reject(err));
            };
            activeAbort.add(onSessionAbort);

            const timer = setTimeout(() => {
                settle(() => {
                    try {
                        req.close(http2.constants.NGHTTP2_CANCEL);
                    } catch {
                        // Ignore
                    }
                    reject(new Error(`gRPC ${method} timed out after ${timeoutMs}ms`));
                });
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
                settle(() => {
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
            });
            req.on("error", (err: unknown) => {
                settle(() => reject(err instanceof Error ? err : new Error(String(err))));
            });
            req.on("close", () => {
                settle(() =>
                    reject(
                        grpcStatus !== 0
                            ? new GrpcError(grpcStatus, grpcMessage || `status ${grpcStatus}`)
                            : new Error(`gRPC ${method} stream closed unexpectedly`),
                    ),
                );
            });

            req.end(wrapGrpcFrame(payload));
        });
    }

    return {
        async getStatus(timeoutMs = 5000): Promise<AndroidStatus> {
            const bytes = await callUnary("getStatus", new Uint8Array(0), timeoutMs);
            return decodeEmulatorStatus(bytes);
        },
        async getScreenshot(
            width: number,
            height: number,
            timeoutMs = 5000,
        ): Promise<AndroidScreenshotFrame> {
            const bytes = await callUnary(
                "getScreenshot",
                encodeImageFormat(width, height),
                timeoutMs,
            );
            return decodeScreenshotImage(bytes);
        },
        streamScreenshot(width, height, onFrame, onEnd) {
            if (closed || session.destroyed || session.closed) {
                onEnd(new Error("Android gRPC client is closed"));
                return () => {};
            }
            let req: http2.ClientHttp2Stream;
            try {
                req = session.request(headers("streamScreenshot"));
            } catch (err) {
                onEnd(err instanceof Error ? err : new Error(String(err)));
                return () => {};
            }
            const chunks: Buffer[] = [];
            let headOffset = 0;
            let totalBytes = 0;
            let ended = false;
            let grpcStatus = 0;
            let grpcMessage = "";

            const finish = (err?: Error) => {
                if (ended) return;
                ended = true;
                activeAbort.delete(onSessionAbort);
                onEnd(err);
            };
            const onSessionAbort = (err: Error) => {
                finish(err);
            };
            activeAbort.add(onSessionAbort);

            const copyRange = (offset: number, length: number): Buffer => {
                const out = Buffer.allocUnsafe(length);
                let skip = offset + headOffset;
                let written = 0;
                for (const c of chunks) {
                    if (skip >= c.byteLength) {
                        skip -= c.byteLength;
                        continue;
                    }
                    const take = Math.min(c.byteLength - skip, length - written);
                    c.copy(out, written, skip, skip + take);
                    written += take;
                    skip = 0;
                    if (written === length) break;
                }
                return out;
            };

            const consume = (count: number): void => {
                let remaining = count;
                totalBytes -= count;
                while (remaining > 0 && chunks.length > 0) {
                    const first = chunks[0];
                    const available = first.byteLength - headOffset;
                    if (remaining < available) {
                        headOffset += remaining;
                        return;
                    }
                    remaining -= available;
                    chunks.shift();
                    headOffset = 0;
                }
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
                if (ended || chunk.byteLength === 0) return;
                chunks.push(chunk);
                totalBytes += chunk.byteLength;
                while (totalBytes >= 5) {
                    const header = copyRange(0, 5);
                    const len = header.readUInt32BE(1);
                    if (len > MAX_GRPC_FRAME_BYTES) {
                        try {
                            req.close(http2.constants.NGHTTP2_CANCEL);
                        } catch {
                            // Ignore
                        }
                        finish(new Error(`gRPC screenshot frame exceeds limit (${len} bytes)`));
                        return;
                    }
                    if (totalBytes < 5 + len) break;
                    const msg = copyRange(5, len);
                    consume(5 + len);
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
            req.on("close", () => {
                finish(
                    grpcStatus !== 0
                        ? new GrpcError(grpcStatus, grpcMessage || `status ${grpcStatus}`)
                        : new Error("Android screenshot stream closed unexpectedly"),
                );
            });
            req.end(wrapGrpcFrame(encodeImageFormat(width, height)));

            return () => {
                ended = true;
                activeAbort.delete(onSessionAbort);
                try {
                    req.close(http2.constants.NGHTTP2_CANCEL);
                } catch {
                    // Ignore
                }
            };
        },
        async sendMouse(input, timeoutMs = 3000) {
            await callUnary("sendMouse", encodeMouseEvent(input), timeoutMs);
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
            failActive(new Error("Android gRPC client closed"));
            try {
                session.destroy();
            } catch {
                // Ignore
            }
        },
    };
}
