/** Whether a request failed because this machine's Taskflow is too old to know it. */
export function isUnsupportedRequest(error: unknown): boolean {
    return /not permitted for mobile|No handler for message type/.test(String(error));
}
