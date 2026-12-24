// Ported from t3code (MIT): apps/server/src/secrets/SecretRequests.ts at 38ca159 (what the agent is told, reworded).
import {
    parseSecretRequestDetails,
    REQUEST_SECRET_TOOL_NAME,
    SECRET_DECLINED_GUIDE,
    SECRET_FILE_GUIDE,
    SECRET_REQUEST_MAX_FIELDS,
    SECRET_SAVED_GUIDE,
    SINGLE_SECRET_KEY,
    type SecretRequestDetails,
} from "@taskflow/shared";
import type { SecretRequestOutcome, SecretRequestService } from "../secrets/secret-request-service";
import type { McpTool, McpToolResult } from "./json-rpc";

const MESSAGES = {
    saved: SECRET_SAVED_GUIDE,
    declined: SECRET_DECLINED_GUIDE,
    waiting:
        "The card is still open. The answer comes as a message after your turn has ended. Finish what works without it, then end your turn. Don't wait for it or ask again.",
    cancelled:
        "The card was closed because the turn was stopped. Ask again only if it is still needed.",
};

function toolError(error: unknown): McpToolResult {
    const text = error instanceof Error ? error.message : "The card couldn't be opened.";
    return { isError: true, content: [{ type: "text", text }] };
}

function toolResult(details: SecretRequestDetails, outcome: SecretRequestOutcome): McpToolResult {
    const structuredContent: Record<string, unknown> = { status: outcome.status };
    if (outcome.status === "saved") {
        if (details.fields) structuredContent.files = outcome.files;
        else structuredContent.file = outcome.files[SINGLE_SECRET_KEY];
    }
    structuredContent.message = MESSAGES[outcome.status];
    return {
        structuredContent,
        content: [{ type: "text", text: JSON.stringify(structuredContent) }],
    };
}

export function requestSecretTool(service: Pick<SecretRequestService, "request">): McpTool {
    return {
        name: REQUEST_SECRET_TOOL_NAME,
        description: `Ask the user for an API key, password or other secret in a private card. Use this instead of asking in chat: open it, don't offer it. One value per field; never combine values. Returns a file path per value. ${SECRET_FILE_GUIDE} Never print it, copy it into code or repeat it in chat. Files are deleted after 24 hours. The call waits a few minutes. If it returns "waiting", the card stays open and the answer comes as a new message after your turn has ended. Finish what you can without it, then end your turn; don't wait or poll for it.`,
        inputSchema: {
            type: "object",
            properties: {
                label: { type: "string", description: "Card title, for example OPENAI_API_KEY." },
                reason: {
                    type: "string",
                    description: "What it is for and where to get it, in one or two sentences.",
                },
                url: {
                    type: "string",
                    description: "The http(s) page where the user gets the value.",
                },
                placeholder: { type: "string", description: "Shown in the empty input." },
                fields: {
                    type: "array",
                    minItems: 1,
                    maxItems: SECRET_REQUEST_MAX_FIELDS,
                    description: "Only for several values in one card. Leave out for a single one.",
                    items: {
                        type: "object",
                        properties: {
                            name: {
                                type: "string",
                                description:
                                    "Key of the value in the result: a letter, then letters, digits or underscores, up to 32.",
                            },
                            label: { type: "string" },
                            placeholder: { type: "string" },
                            secret: {
                                type: "boolean",
                                description:
                                    "Default true. False shows the text while it is typed, for example for an email address.",
                            },
                            optional: { type: "boolean", description: "Default false." },
                        },
                        required: ["name", "label"],
                    },
                },
            },
            required: ["label", "reason"],
        },
        annotations: {
            title: "Ask for a secret",
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
        },
        // Claude would otherwise defer the tool and ask for the key in the chat.
        _meta: { "anthropic/alwaysLoad": true },
        longRunning: true,
        async call(sessionId, args, { signal }) {
            try {
                const details = parseSecretRequestDetails(args);
                const { outcome, handedOver } = await service.request(sessionId, details, signal);
                return { ...toolResult(details, outcome), handedOver };
            } catch (error) {
                return toolError(error);
            }
        },
    };
}
