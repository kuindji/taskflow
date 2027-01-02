import { afterEach, describe, expect, test } from "bun:test";
import http2 from "node:http2";
import {
    createAndroidGrpcClient,
    decodeEmulatorStatus,
    decodeScreenshotImage,
    encodeImageFormat,
    encodeKeyboardEvent,
    encodeMouseEvent,
    encodePhysicalRotation,
    encodeVarint,
    encodeVmRunState,
    GrpcError,
    wrapGrpcFrame,
} from "../../../src/services/sim/android-grpc";

function fieldBytes(field: number, payload: Uint8Array): Uint8Array {
    return new Uint8Array([
        ...encodeVarint((field << 3) | 2),
        ...encodeVarint(payload.byteLength),
        ...payload,
    ]);
}

function fieldString(field: number, value: string): Uint8Array {
    return fieldBytes(field, new TextEncoder().encode(value));
}

function fieldVarint(field: number, value: number): Uint8Array {
    return new Uint8Array([...encodeVarint((field << 3) | 0), ...encodeVarint(value)]);
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
    const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
        out.set(part, offset);
        offset += part.byteLength;
    }
    return out;
}

describe("android protobuf wire encoding fixtures", () => {
    test("encodes ImageFormat matching emulator_controller.proto field numbers (3=width, 4=height)", () => {
        // field 3 varint 540 -> tag (3<<3)|0 = 0x18, varint(540) = [0x9c, 0x04]
        // field 4 varint 960 -> tag (4<<3)|0 = 0x20, varint(960) = [0xc0, 0x07]
        expect(Array.from(encodeImageFormat(540, 960))).toEqual([
            0x18, 0x9c, 0x04, 0x20, 0xc0, 0x07,
        ]);
    });

    test("encodes MouseEvent for press and release", () => {
        // MouseEvent { x=0, y=0, buttons=0 } -> all proto3 defaults omitted
        expect(Array.from(encodeMouseEvent({ x: 0, y: 0, buttons: 0 }))).toEqual([]);
        // MouseEvent { x=10, y=20, buttons=1 } -> field 1=10, field 2=20, field 3=1
        expect(Array.from(encodeMouseEvent({ x: 10, y: 20, buttons: 1 }))).toEqual([
            0x08, 10, 0x10, 20, 0x18, 1,
        ]);
    });

    test("encodes KeyboardEvent, PhysicalModelValue rotation, and VmRunState SHUTDOWN", () => {
        // KeyboardEvent { eventType=2 (keypress), key="GoHome" }
        const kb = encodeKeyboardEvent({ eventType: 2, key: "GoHome" });
        expect(Array.from(kb)).toEqual([
            0x10,
            0x02,
            0x22,
            0x06,
            ...Array.from(new TextEncoder().encode("GoHome")),
        ]);

        // VmRunState { state=5 (SHUTDOWN) } -> field 1 varint 5 -> [0x08, 0x05]
        expect(Array.from(encodeVmRunState(5))).toEqual([0x08, 0x05]);

        // PhysicalModelValue { target=1, value={ data=[0,0,90] packed float32 } }
        const rot = encodePhysicalRotation(90);
        expect(rot[0]).toBe(0x08);
        expect(rot[1]).toBe(0x01);
        expect(rot[2]).toBe(0x1a); // field 3 wire 2
        const dv = new DataView(rot.buffer, rot.byteOffset + rot.byteLength - 4, 4);
        expect(dv.getFloat32(0, true)).toBe(90);
    });

    test("decodes EmulatorStatus hardwareConfig LCD dimensions and Image rotation", () => {
        const entryW = concatBytes(fieldString(1, "hw.lcd.width"), fieldString(2, "1080"));
        const entryH = concatBytes(fieldString(1, "hw.lcd.height"), fieldString(2, "2400"));
        const entryList = concatBytes(fieldBytes(1, entryW), fieldBytes(1, entryH));
        const statusBytes = concatBytes(
            fieldString(1, "36.5.10.0"),
            fieldVarint(3, 1),
            fieldBytes(5, entryList),
        );
        expect(decodeEmulatorStatus(statusBytes)).toEqual({
            version: "36.5.10.0",
            booted: true,
            lcdWidth: 1080,
            lcdHeight: 2400,
        });

        const rotMsg = fieldVarint(1, 3); // REVERSE_LANDSCAPE
        const fmtMsg = concatBytes(fieldBytes(2, rotMsg), fieldVarint(3, 960), fieldVarint(4, 432));
        const imgMsg = concatBytes(
            fieldBytes(1, fmtMsg),
            fieldBytes(4, new Uint8Array([137, 80, 78, 71])),
        );
        const decoded = decodeScreenshotImage(imgMsg);
        expect(decoded.width).toBe(960);
        expect(decoded.height).toBe(432);
        expect(decoded.rotation).toBe(3);
        expect(Array.from(decoded.png)).toEqual([137, 80, 78, 71]);
    });
});

describe("createAndroidGrpcClient over HTTP/2", () => {
    let server: http2.Http2Server | null = null;

    afterEach(async () => {
        if (server) {
            const s = server;
            server = null;
            await new Promise<void>((resolve) => s.close(() => resolve()));
        }
    });

    test("attaches Bearer token, handles unary + chunked streamScreenshot + grpc-status errors", async () => {
        const receivedAuth: (string | undefined)[] = [];
        const receivedPaths: string[] = [];

        server = http2.createServer();
        server.on("stream", (stream, headers) => {
            const path = headers[":path"] ?? "";
            const auth =
                typeof headers.authorization === "string" ? headers.authorization : undefined;
            receivedAuth.push(auth);
            receivedPaths.push(path);

            stream.on("data", () => {});
            stream.on("end", () => {
                const respondWithTrailers = (
                    trailers: Record<string, string>,
                    writeBody?: () => void,
                ) => {
                    stream.respond(
                        { ":status": 200, "content-type": "application/grpc" },
                        { waitForTrailers: true },
                    );
                    stream.once("wantTrailers", () => {
                        stream.sendTrailers(trailers);
                    });
                    writeBody?.();
                    stream.end();
                };

                if (auth !== "Bearer secret-token") {
                    respondWithTrailers({ "grpc-status": "16", "grpc-message": "bad%20token" });
                    return;
                }
                if (path.endsWith("/getStatus")) {
                    const body = concatBytes(fieldString(1, "36.5"), fieldVarint(3, 1));
                    respondWithTrailers({ "grpc-status": "0" }, () => {
                        stream.write(wrapGrpcFrame(body));
                    });
                    return;
                }
                if (path.endsWith("/streamScreenshot")) {
                    const fmt = concatBytes(fieldVarint(3, 400), fieldVarint(4, 800));
                    const msg1 = concatBytes(
                        fieldBytes(1, fmt),
                        fieldBytes(4, new Uint8Array([1, 2, 3, 4])),
                    );
                    const msg2 = concatBytes(
                        fieldBytes(1, fmt),
                        fieldBytes(4, new Uint8Array([5, 6])),
                    );
                    const frame1 = wrapGrpcFrame(msg1);
                    const frame2 = wrapGrpcFrame(msg2);
                    respondWithTrailers({ "grpc-status": "0" }, () => {
                        stream.write(frame1.subarray(0, 4));
                        stream.write(Buffer.concat([frame1.subarray(4), frame2]));
                    });
                    return;
                }
                respondWithTrailers({ "grpc-status": "0" });
            });
        });

        const port = await new Promise<number>((resolve) => {
            server!.listen(0, "127.0.0.1", () => {
                const addr = server!.address();
                resolve(typeof addr === "object" && addr ? addr.port : 0);
            });
        });

        // Wrong token fails with GrpcError(16)
        const badClient = createAndroidGrpcClient(port, "wrong");
        let authErr: unknown;
        try {
            await badClient.getStatus();
        } catch (error) {
            authErr = error;
        }
        expect(authErr).toBeInstanceOf(GrpcError);
        badClient.close();

        // Valid token succeeds on unary + chunked streamScreenshot
        const client = createAndroidGrpcClient(port, "secret-token");
        const status = await client.getStatus();
        expect(status.version).toBe("36.5");
        expect(status.booted).toBe(true);

        const frames: number[][] = [];
        await new Promise<void>((resolve, reject) => {
            client.streamScreenshot(
                400,
                800,
                (f) => frames.push(Array.from(f.png)),
                (err) => (err ? reject(err) : resolve()),
            );
        });
        expect(frames).toEqual([
            [1, 2, 3, 4],
            [5, 6],
        ]);

        await client.sendMouse({ x: 100, y: 200, buttons: 1 });
        await client.sendKey({ eventType: 2, key: "GoHome" });
        await client.setRotation(90);
        await client.shutdownVm();
        client.close();

        expect(receivedAuth[0]).toBe("Bearer wrong");
        expect(receivedPaths).toContain("/android.emulation.control.EmulatorController/setVmState");
    });

    test("close rejects active RPCs and ends active screenshot streams immediately", async () => {
        server = http2.createServer();
        server.on("stream", (stream) => {
            stream.on("data", () => {});
            // Intentionally hang without responding
        });

        const port = await new Promise<number>((resolve) => {
            server!.listen(0, "127.0.0.1", () => {
                const addr = server!.address();
                resolve(typeof addr === "object" && addr ? addr.port : 0);
            });
        });

        const client = createAndroidGrpcClient(port, "secret-token");
        const unaryPromise = client.getStatus(10_000).catch((err: unknown) => err);
        let streamEndErr: Error | undefined;
        const streamEnded = new Promise<void>((resolve) => {
            client.streamScreenshot(
                400,
                800,
                () => {},
                (err) => {
                    streamEndErr = err;
                    resolve();
                },
            );
        });

        client.close();

        const unaryErr = await unaryPromise;
        await streamEnded;
        expect(unaryErr).toBeInstanceOf(Error);
        expect((unaryErr as Error).message).toContain("closed");
        expect(streamEndErr).toBeInstanceOf(Error);
        expect(streamEndErr?.message).toContain("closed");
    });
});
