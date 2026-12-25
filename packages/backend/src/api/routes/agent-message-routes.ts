import type { ApiRouter } from "../router";
import { starterSessionId } from "../starter-session";
import {
    isAgentMessageError,
    type AgentMessageService,
} from "../../services/agent-message-service";
import { NotFoundError } from "../../services/errors";
import { errorResponse, jsonResponse } from "./response-helpers";

interface AgentMessageRouteDeps {
    apiRouter: ApiRouter;
    agentMessages: AgentMessageService;
}

async function readText(req: Request): Promise<string | null> {
    try {
        const body: unknown = await req.json();
        if (typeof body !== "object" || body === null || !("text" in body)) return null;
        return typeof body.text === "string" ? body.text : null;
    } catch {
        return null;
    }
}

/** How agents in a terminal see and message the running chats; chats have tools for it. */
export function registerAgentMessageRoutes({
    apiRouter,
    agentMessages,
}: AgentMessageRouteDeps): void {
    apiRouter.register("GET", "/api/chats", async (req, _params, ctx) =>
        jsonResponse({
            chats: await agentMessages.list({ sessionId: starterSessionId(req, ctx) ?? null }),
        }),
    );

    apiRouter.register("GET", "/api/chats/:sessionId/messages", async (req, { sessionId }) => {
        const query = new URL(req.url).searchParams;
        const limit = query.get("limit") ?? undefined;
        if (limit !== undefined && !/^[1-9]\d*$/.test(limit)) {
            return errorResponse("limit must be a whole number from 1", 400);
        }
        try {
            return jsonResponse(
                await agentMessages.read(sessionId, {
                    before: query.get("before") ?? undefined,
                    limit: limit === undefined ? undefined : Number(limit),
                }),
            );
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return errorResponse(message, error instanceof NotFoundError ? 404 : 409);
        }
    });

    apiRouter.register(
        "POST",
        "/api/chats/:sessionId/messages",
        async (req, { sessionId }, ctx) => {
            const text = await readText(req);
            if (text === null) return errorResponse("text is required", 400);
            const result = await agentMessages.send(
                { sessionId: starterSessionId(req, ctx) ?? null },
                sessionId,
                text,
            );
            const { outcome, message } = result;
            // An error status makes the CLI fail and print the reason.
            return isAgentMessageError(outcome)
                ? jsonResponse({ error: message, outcome }, 409)
                : jsonResponse(result);
        },
    );
}
