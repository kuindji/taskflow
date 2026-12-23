/** Whether a request failed because the machine's Taskflow is from before it existed. */
function isUnsupportedRequest(error: unknown, type: string): boolean {
    if (!(error instanceof Error)) return false;
    return (
        error.message === `No handler for message type: ${type}` ||
        // What a phone gets.
        error.message === `Message type "${type}" is not permitted for mobile`
    );
}

export { isUnsupportedRequest };
