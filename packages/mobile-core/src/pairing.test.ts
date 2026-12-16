import { describe, expect, test } from "bun:test";
import { exchangeMobilePairCode, parseMachineAddress, parsePairingLink } from "./pairing";
import type { FetchInitLike, FetchLike, FetchResponseLike } from "./types";

const LINK = "taskflow://pair?host=https%3A%2F%2Fstudio.tail4c21.ts.net%3A8443&code=AB12CD34";

describe("parsePairingLink", () => {
    test("reads the origin and code", () => {
        expect(parsePairingLink(LINK)).toEqual({
            origin: "https://studio.tail4c21.ts.net:8443",
            code: "AB12CD34",
        });
    });

    test("drops a trailing slash in host and normalises the code", () => {
        expect(
            parsePairingLink(
                `taskflow://pair?host=${encodeURIComponent("https://studio.tail4c21.ts.net/")}&code=ab12-cd34`,
            ),
        ).toEqual({ origin: "https://studio.tail4c21.ts.net", code: "AB12CD34" });
    });

    test("rejects other schemes, other paths and a missing code or host", () => {
        expect(parsePairingLink(LINK.replace("taskflow:", "https:"))).toBeNull();
        expect(parsePairingLink(LINK.replace("//pair", "//other"))).toBeNull();
        expect(parsePairingLink(LINK.replace("&code=AB12CD34", ""))).toBeNull();
        expect(parsePairingLink(LINK.replace("&code=AB12CD34", "&code=-- "))).toBeNull();
        expect(parsePairingLink("taskflow://pair?code=AB12CD34")).toBeNull();
        expect(parsePairingLink("not a link")).toBeNull();
    });

    test("rejects plain http, and allows loopback http only when asked", () => {
        const httpLink = (host: string) =>
            `taskflow://pair?host=${encodeURIComponent(host)}&code=AB12CD34`;
        expect(parsePairingLink(httpLink("http://studio.ts.net"))).toBeNull();
        expect(parsePairingLink(httpLink("http://127.0.0.1:18799"))).toBeNull();
        expect(
            parsePairingLink(httpLink("http://127.0.0.1:18799"), { allowLoopbackHttp: true }),
        ).toEqual({
            origin: "http://127.0.0.1:18799",
            code: "AB12CD34",
        });
    });
});

describe("parseMachineAddress", () => {
    test("canonicalises a MagicDNS host with or without scheme and port", () => {
        expect(parseMachineAddress("Studio.tail4c21.ts.net")).toBe(
            "https://studio.tail4c21.ts.net",
        );
        expect(parseMachineAddress("studio.tail4c21.ts.net:8443/")).toBe(
            "https://studio.tail4c21.ts.net:8443",
        );
        expect(parseMachineAddress(" https://studio.tail4c21.ts.net:8443/ ")).toBe(
            "https://studio.tail4c21.ts.net:8443",
        );
    });

    test("canonicalises the port number and drops the default", () => {
        expect(parseMachineAddress("studio.tail4c21.ts.net:443")).toBe(
            "https://studio.tail4c21.ts.net",
        );
        expect(parseMachineAddress("studio.tail4c21.ts.net:00443")).toBe(
            "https://studio.tail4c21.ts.net",
        );
        expect(parseMachineAddress("studio.tail4c21.ts.net:08443")).toBe(
            "https://studio.tail4c21.ts.net:8443",
        );
        expect(parseMachineAddress("studio.tail4c21.ts.net:0")).toBeNull();
        expect(parseMachineAddress("studio.tail4c21.ts.net:70000")).toBeNull();
    });

    test("rejects non-Tailscale hosts, userinfo, paths, queries, fragments and http", () => {
        for (const input of [
            "https://evil.example.com",
            "https://user@studio.tail4c21.ts.net",
            "https://studio.tail4c21.ts.net/x",
            "https://studio.tail4c21.ts.net?a=1",
            "https://studio.tail4c21.ts.net#c",
            "http://studio.tail4c21.ts.net",
            "ftp://studio.tail4c21.ts.net",
            "https://ts.net",
            "https://studio.ts.net.evil.com",
            "",
        ]) {
            expect(parseMachineAddress(input)).toBeNull();
        }
    });

    test("loopback http only with allowLoopbackHttp", () => {
        expect(parseMachineAddress("http://localhost:18799")).toBeNull();
        expect(parseMachineAddress("http://localhost:18799", { allowLoopbackHttp: true })).toBe(
            "http://localhost:18799",
        );
        expect(parseMachineAddress("http://127.0.0.1", { allowLoopbackHttp: true })).toBe(
            "http://127.0.0.1",
        );
        expect(parseMachineAddress("http://10.0.0.2", { allowLoopbackHttp: true })).toBeNull();
    });
});

describe("exchangeMobilePairCode", () => {
    function recordingFetch(response: FetchResponseLike | (() => Promise<FetchResponseLike>)) {
        const calls: Array<{ url: string; init: FetchInitLike }> = [];
        const fetchImpl: FetchLike = async (url, init) => {
            calls.push({ url, init });
            return typeof response === "function" ? response() : response;
        };
        return { calls, fetchImpl };
    }

    const device = {
        id: "d1",
        deviceName: "iPhone",
        createdAt: "2026-12-16T00:00:00Z",
        lastSeenAt: "2026-12-16T00:00:00Z",
        expiresAt: "2027-03-16T00:00:00Z",
        connected: false,
    };

    test("posts the code and device name to <origin>/api/mobile/pair/exchange without following redirects", async () => {
        const { calls, fetchImpl } = recordingFetch(
            new Response(JSON.stringify({ ok: true, token: "id.secret", device }), { status: 200 }),
        );
        const result = await exchangeMobilePairCode(
            "https://studio.tail4c21.ts.net:8443",
            "AB12CD34",
            "iPhone",
            fetchImpl,
        );
        expect(result).toEqual({ ok: true, token: "id.secret", device });
        expect(calls).toHaveLength(1);
        expect(calls[0].url).toBe("https://studio.tail4c21.ts.net:8443/api/mobile/pair/exchange");
        expect(calls[0].init.method).toBe("POST");
        expect(calls[0].init.redirect).toBe("manual");
        expect(JSON.parse(calls[0].init.body ?? "")).toEqual({
            code: "AB12CD34",
            deviceName: "iPhone",
        });
    });

    test("maps 401 and 429 to failures with the server's message or a fallback", async () => {
        const unauthorized = await exchangeMobilePairCode(
            "https://studio.ts.net",
            "AB12CD34",
            "iPhone",
            recordingFetch(new Response(JSON.stringify({ error: "Code expired" }), { status: 401 }))
                .fetchImpl,
        );
        expect(unauthorized).toEqual({ ok: false, error: "Code expired", status: 401 });

        const limited = await exchangeMobilePairCode(
            "https://studio.ts.net",
            "AB12CD34",
            "iPhone",
            recordingFetch(new Response("not json", { status: 429 })).fetchImpl,
        );
        expect(limited).toEqual({
            ok: false,
            error: "Too many pairing attempts. Wait a minute and try again.",
            status: 429,
        });
    });

    test("a redirect, followed or opaque, is a failure", async () => {
        const redirected = await exchangeMobilePairCode(
            "https://studio.ts.net",
            "AB12CD34",
            "iPhone",
            recordingFetch(
                new Response(null, {
                    status: 307,
                    headers: { Location: "https://evil.example.com" },
                }),
            ).fetchImpl,
        );
        expect(redirected.ok).toBe(false);

        const opaque: FetchResponseLike = {
            ok: false,
            status: 0,
            type: "opaqueredirect",
            json: async () => null,
        };
        const opaqueResult = await exchangeMobilePairCode(
            "https://studio.ts.net",
            "AB12CD34",
            "iPhone",
            recordingFetch(opaque).fetchImpl,
        );
        expect(opaqueResult.ok).toBe(false);

        // Even a 200 that came through a redirect is refused.
        const followed: FetchResponseLike = {
            ok: true,
            status: 200,
            type: "opaqueredirect",
            json: async () => ({ ok: true, token: "id.secret", device }),
        };
        expect(
            (
                await exchangeMobilePairCode(
                    "https://studio.ts.net",
                    "AB12CD34",
                    "iPhone",
                    recordingFetch(followed).fetchImpl,
                )
            ).ok,
        ).toBe(false);
    });

    test("a network error is a status-0 failure", async () => {
        const result = await exchangeMobilePairCode(
            "https://studio.ts.net",
            "AB12CD34",
            "iPhone",
            async () => {
                throw new Error("offline");
            },
        );
        expect(result).toEqual({ ok: false, error: "Unable to reach Taskflow server.", status: 0 });
    });
});
