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
        const text = await readBody(request);
        if (text === null) return answer(413, { error: "too-large" });
        const parsed = parseTicketRequest(text);
        if (!parsed) return answer(400, { error: "malformed" });
        const issued = await issueTicket(parsed, env, deps);
        return issued ? answer(200, issued) : answer(403, { error: "refused" });
    }
    if (isPost && pathname === RELAY_PATHS.send) {
        const text = await readBody(request);
        if (text === null) return answer(413, { error: "too-large" });
        const parsed = parseSendRequest(text);
        if (!parsed) return answer(400, { error: "malformed" });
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
