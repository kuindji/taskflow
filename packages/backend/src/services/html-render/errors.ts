export type HtmlRenderErrorCode =
    "invalid_request" | "not_found" | "too_large" | "images_missing" | "unavailable";
export class HtmlRenderError extends Error {
    constructor(
        readonly code: HtmlRenderErrorCode,
        message: string,
        readonly missingImages?: string[],
    ) {
        super(message);
        this.name = "HtmlRenderError";
    }
}

export function htmlRenderFailure(cause: unknown): Error {
    return cause instanceof Error ? cause : new HtmlRenderError("unavailable", String(cause));
}
