// Creates a pairing code on a local dev backend, for simulator checks over loopback.
//
// Usage: bun packages/mobile/scripts/dev-pair.ts --port-file <file> [--info]
//
// Start the backend with TASKFLOW_PORT_FILE=<file> (and TASKFLOW_DEV=1, so pairing works without
// Tailscale): without it the backend writes its port and token to a PID-scoped temp file.
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";

import {
    MSG,
    type MobilePairCreateResponse,
    type SystemInfo,
    type WsRequest,
    type WsResponse,
} from "@taskflow/shared";

const { values } = parseArgs({
    options: { "port-file": { type: "string" }, info: { type: "boolean", default: false } },
});
const portFile = values["port-file"];
if (!portFile) {
    console.error("Usage: bun packages/mobile/scripts/dev-pair.ts --port-file <file> [--info]");
    process.exit(2);
}

const [portLine, token] = (await readFile(portFile, "utf8")).split("\n");
const port = Number(portLine);
if (!Number.isInteger(port) || port <= 0 || !token) {
    console.error(`${portFile} does not hold a port and a token`);
    process.exit(1);
}

const ws = new WebSocket(`ws://127.0.0.1:${port}`, ["taskflow", `taskflow.auth.${token}`]);
const REQUEST_TIMEOUT_MS = 15_000;

interface Pending {
    resolve: (response: WsResponse) => void;
    reject: (error: Error) => void;
}
const pending = new Map<string, Pending>();

function failAll(error: Error): void {
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
}

ws.onmessage = (event) => {
    const message = JSON.parse(String(event.data)) as Partial<WsResponse>;
    if (typeof message.correlationId !== "string") return;
    const entry = pending.get(message.correlationId);
    pending.delete(message.correlationId);
    entry?.resolve(message as WsResponse);
};

async function request<T>(type: string, payload: unknown = {}): Promise<T> {
    const correlationId = crypto.randomUUID();
    const message: WsRequest = { correlationId, type, payload };
    const response = await new Promise<WsResponse>((resolve, reject) => {
        const timer = setTimeout(() => {
            pending.delete(correlationId);
            reject(new Error(`${type}: no reply after ${REQUEST_TIMEOUT_MS / 1000} s`));
        }, REQUEST_TIMEOUT_MS);
        pending.set(correlationId, {
            resolve: (value) => {
                clearTimeout(timer);
                resolve(value);
            },
            reject: (error) => {
                clearTimeout(timer);
                reject(error);
            },
        });
        ws.send(JSON.stringify(message));
    });
    if (response.error) throw new Error(`${type}: ${response.error}`);
    return response.payload as T;
}

function opened(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        const fail = (reason: string) => {
            clearTimeout(timer);
            reject(new Error(`Could not connect to ws://127.0.0.1:${port}: ${reason}`));
        };
        const timer = setTimeout(() => fail("no handshake"), REQUEST_TIMEOUT_MS);
        ws.onopen = () => {
            clearTimeout(timer);
            resolve();
        };
        ws.onerror = () => fail("error");
        ws.onclose = (event) => fail(`closed (${event.code})`);
    });
}

try {
    await opened();
    // A backend that restarts mid-request closes the socket; fail what is waiting instead of hanging.
    ws.onclose = (event) => failAll(new Error(`Connection closed (${event.code})`));
    ws.onerror = () => failAll(new Error("Connection error"));
    const pair = await request<MobilePairCreateResponse>(MSG.MOBILE_PAIR_CREATE);
    console.log(`link: ${pair.url}`);
    console.log(`code: ${pair.code.slice(0, 4)}-${pair.code.slice(4)}`);
    console.log(`expires: ${new Date(pair.expiresAt).toLocaleString()}`);
    if (values.info) {
        const info = await request<SystemInfo>(MSG.SYSTEM_INFO);
        console.log(JSON.stringify(info, null, 4));
    }
} finally {
    ws.close();
}
