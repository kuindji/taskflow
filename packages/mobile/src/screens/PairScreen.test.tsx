import { afterEach, describe, expect, test } from "bun:test";
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { PairScreen } from "./PairScreen";
import { extractPairCodeFromHash, type FetchLike } from "../lib/mobile-client";

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: (() => void)[] = [];

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    document.body.innerHTML = "";
});

function setNativeInputValue(input: HTMLInputElement, value: string): void {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
}

function requestUrl(input: RequestInfo | URL): string {
    if (typeof input === "string") return input;
    if (input instanceof URL) return input.toString();
    return input.url;
}

function parseJsonBody(init?: RequestInit): Record<string, unknown> {
    const raw = typeof init?.body === "string" ? init.body : "{}";
    return JSON.parse(raw) as Record<string, unknown>;
}

function flush(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("PairScreen", () => {
    test("extracts #code from hash, immediately scrubs URL via replaceUrl, and delivers exchanged token", async () => {
        expect(extractPairCodeFromHash("#code=secret-pair-code")).toBe("secret-pair-code");
        expect(extractPairCodeFromHash("#foo=1&code=abc_123")).toBe("abc_123");
        expect(extractPairCodeFromHash("")).toBeNull();

        const replacedUrls: string[] = [];
        const pairedTokens: string[] = [];
        const capturedBodies: Array<Record<string, unknown>> = [];
        let replacedBeforeFetch = false;

        const fetchImpl: FetchLike = async (input, init) => {
            expect(requestUrl(input)).toBe("/api/mobile/pair/exchange");
            replacedBeforeFetch = replacedUrls.length > 0;
            capturedBodies.push(parseJsonBody(init));
            return new Response(
                JSON.stringify({
                    ok: true,
                    token: "dev1.mobile-secret-token",
                    device: {
                        id: "dev1",
                        deviceName: "iPhone",
                        createdAt: "2026-12-13T00:00:00.000Z",
                        lastSeenAt: "2026-12-13T00:00:00.000Z",
                        expiresAt: "2027-03-13T00:00:00.000Z",
                        connected: false,
                    },
                }),
                { status: 200 },
            );
        };

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(() => act(() => root.unmount()));

        await act(async () => {
            root.render(
                <PairScreen
                    initialHash="#code=qr-one-time-code"
                    replaceUrl={(nextUrl) => replacedUrls.push(nextUrl)}
                    fetchImpl={fetchImpl}
                    onPaired={(token) => pairedTokens.push(token)}
                />,
            );
            await flush();
        });

        expect(replacedUrls).toEqual(["/mobile/"]);
        expect(replacedBeforeFetch).toBe(true);
        expect(capturedBodies[0]?.code).toBe("qr-one-time-code");
        expect(pairedTokens).toEqual(["dev1.mobile-secret-token"]);
    });

    test("manual code fallback shows clear error for expired code and succeeds on valid code", async () => {
        const pairedTokens: string[] = [];
        const fetchImpl: FetchLike = async (_input, init) => {
            const body = parseJsonBody(init);
            if (body.code === "expired-code") {
                return new Response(JSON.stringify({ error: "Invalid or expired pairing code" }), {
                    status: 401,
                });
            }
            return new Response(
                JSON.stringify({
                    ok: true,
                    token: "dev2.fresh-token",
                    device: {
                        id: "dev2",
                        deviceName: "Ivan iPhone",
                        createdAt: "2026-12-13T00:00:00.000Z",
                        lastSeenAt: "2026-12-13T00:00:00.000Z",
                        expiresAt: "2027-03-13T00:00:00.000Z",
                        connected: false,
                    },
                }),
                { status: 200 },
            );
        };

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(() => act(() => root.unmount()));

        act(() => {
            root.render(
                <PairScreen
                    initialHash=""
                    fetchImpl={fetchImpl}
                    onPaired={(token) => pairedTokens.push(token)}
                />,
            );
        });

        const codeInput = container.querySelector<HTMLInputElement>('input[name="code"]');
        const submitBtn = container.querySelector<HTMLButtonElement>('button[type="submit"]');
        if (!codeInput || !submitBtn) throw new Error("Expected code input and submit button");

        act(() => {
            setNativeInputValue(codeInput, "expired-code");
        });
        await act(async () => {
            submitBtn.click();
            await flush();
        });

        expect(container.querySelector('[data-testid="pair-error"]')?.textContent).toContain(
            "Invalid or expired pairing code",
        );
        expect(pairedTokens).toEqual([]);

        act(() => {
            setNativeInputValue(codeInput, "valid-code");
        });
        await act(async () => {
            submitBtn.click();
            await flush();
        });

        expect(pairedTokens).toEqual(["dev2.fresh-token"]);
    });

    test("preserves QR auto-pair result through React StrictMode effect replay", async () => {
        const pairedTokens: string[] = [];
        let fetchCount = 0;

        const fetchImpl: FetchLike = async () => {
            fetchCount += 1;
            return new Response(
                JSON.stringify({
                    ok: true,
                    token: "dev3.strict-mode-token",
                    device: {
                        id: "dev3",
                        deviceName: "iPhone",
                        createdAt: "2026-12-13T00:00:00.000Z",
                        lastSeenAt: "2026-12-13T00:00:00.000Z",
                        expiresAt: "2027-03-13T00:00:00.000Z",
                        connected: false,
                    },
                }),
                { status: 200 },
            );
        };

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(() => act(() => root.unmount()));

        await act(async () => {
            root.render(
                <StrictMode>
                    <PairScreen
                        initialHash="#code=strict-once-code"
                        replaceUrl={() => {}}
                        fetchImpl={fetchImpl}
                        onPaired={(token) => pairedTokens.push(token)}
                    />
                </StrictMode>,
            );
            await flush();
        });

        expect(fetchCount).toBe(1);
        expect(pairedTokens).toEqual(["dev3.strict-mode-token"]);
    });
});
