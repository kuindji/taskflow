/** The backend answered a request with an error; after any other error its outcome is unknown. */
export class RequestRefusedError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "RequestRefusedError";
    }
}

const UNSUPPORTED_PREFIX = "No handler for message type";

/** The backend is older than the request and doesn't know it. */
export function isUnsupportedRequest(error: unknown): boolean {
    return error instanceof Error && error.message.startsWith(UNSUPPORTED_PREFIX);
}
