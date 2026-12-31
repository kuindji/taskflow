import { RELAY_PATHS, type RelayChallengeResponse } from "@taskflow/shared/push-relay";
import { createChallenge } from "./challenge";
import type { Env, RelayDeps } from "./env";
import { parseSendRequest, parseTicketRequest, readBody } from "./requests";
import { deriveKeys } from "./secrets";
import { sendNotification } from "./send";
import { issueTicket } from "./tickets";

/** What Cloudflare calls. */
export interface Relay {
    fetch(request: Request, env: Env): Promise<Response>;
}

function answer(status: number, body: object): Response {
    return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/** Whether this address may still ask for challenges and tickets. */
async function mayRegister(request: Request, env: Env): Promise<boolean> {
    // Cloudflare always sets it, and a client can't.
    const key = request.headers.get("CF-Connecting-IP") ?? "";
    return (await env.REGISTER_LIMIT.limit({ key })).success;
}

/** What was sent, or the answer to something that can't be read. */
async function parseBody<T>(
    request: Request,
    parse: (text: string) => T | null,
): Promise<T | Response> {
    const body = await readBody(request);
    if ("error" in body) return answer(body.error === "too-large" ? 413 : 400, body);
    return parse(body.text) ?? answer(400, { error: "malformed" });
}

async function respond(request: Request, env: Env, deps: RelayDeps): Promise<Response> {
    const { pathname } = new URL(request.url);
    const isPost = request.method === "POST";

    if (request.method === "GET" && pathname === RELAY_PATHS.challenge) {
        if (!(await mayRegister(request, env))) return answer(429, { error: "too-many-requests" });
        const keys = await deriveKeys(env.SEALING_SECRET, env.SEALING_SECRET_PREVIOUS);
        const body: RelayChallengeResponse = { challenge: await createChallenge(keys, deps.now()) };
        return answer(200, body);
    }
    if (isPost && pathname === RELAY_PATHS.ticket) {
        if (!(await mayRegister(request, env))) return answer(429, { error: "too-many-requests" });
        const parsed = await parseBody(request, parseTicketRequest);
        if (parsed instanceof Response) return parsed;
        const issued = await issueTicket(parsed, env, deps);
        return issued ? answer(200, issued) : answer(403, { error: "refused" });
    }
    if (isPost && pathname === RELAY_PATHS.send) {
        const parsed = await parseBody(request, parseSendRequest);
        if (parsed instanceof Response) return parsed;
        return answer(200, await sendNotification(parsed, env, deps));
    }
    return answer(404, { error: "not-found" });
}

export function createRelay(deps: RelayDeps): Relay {
    return {
        async fetch(request, env) {
            try {
                return await respond(request, env, deps);
            } catch (error) {
                console.error(error instanceof Error ? error.message : "unknown error");
                return answer(500, { error: "internal" });
            }
        },
    };
}
