import { generateKeyPairSync } from "node:crypto";
import { spyOn } from "bun:test";
import type { Env, RateLimit } from "../src/env";
import { randomSecret } from "./helpers";

export const BUNDLE_ID = "com.example.app";
export const TEAM_ID = "TEAM123456";

/** Lets `allowed` requests per key through. */
class FakeLimit implements RateLimit {
    readonly keys: string[] = [];
    constructor(public allowed = Infinity) {}
    limit({ key }: { key: string }): Promise<{ success: boolean }> {
        this.keys.push(key);
        const used = this.keys.filter((other) => other === key).length;
        return Promise.resolve({ success: used <= this.allowed });
    }
}

export interface FakeEnv extends Env {
    TICKET_LIMIT: FakeLimit;
    DEVICE_LIMIT: FakeLimit;
    REGISTER_LIMIT: FakeLimit;
}

/** A deployment with throwaway secrets. */
export function fakeEnv(changes: Partial<Env> = {}): FakeEnv {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    return {
        BUNDLE_ID,
        ENVIRONMENT: "production",
        BLOCKED: "",
        APNS_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
        APNS_KEY_ID: "ABC1234567",
        APNS_TEAM_ID: TEAM_ID,
        SEALING_SECRET: randomSecret(),
        ...changes,
        TICKET_LIMIT: new FakeLimit(),
        DEVICE_LIMIT: new FakeLimit(),
        REGISTER_LIMIT: new FakeLimit(),
    };
}

interface Sent {
    url: string;
    init: RequestInit;
    headers: Record<string, string>;
    body: unknown;
}

/** Apple's push service, answering 200 unless told otherwise. */
export function fakeApple() {
    const sent: Sent[] = [];
    const apple = {
        sent,
        answer: (): Response | Promise<Response> => new Response(null, { status: 200 }),
        refuse(status: number, reason: string) {
            apple.answer = () => Response.json({ reason }, { status });
        },
        async fetch(url: string, init: RequestInit): Promise<Response> {
            sent.push({
                url,
                init,
                headers: Object.fromEntries(new Headers(init.headers)),
                body: typeof init.body === "string" ? JSON.parse(init.body) : null,
            });
            return apple.answer();
        },
    };
    return apple;
}

/** Keeps what is logged off the screen. */
export function captureLog() {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
        spyOn(console, level).mockImplementation(() => {}),
    );
    return {
        lines: () =>
            spies.flatMap((spy) =>
                spy.mock.calls.map((parts: unknown[]) =>
                    parts
                        .map((part) => (typeof part === "string" ? part : Bun.inspect(part)))
                        .join(" "),
                ),
            ),
        restore: () => {
            for (const spy of spies) spy.mockRestore();
        },
    };
}
