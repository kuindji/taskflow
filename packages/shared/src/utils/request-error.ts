/** The backend answered a request with an error; after any other error its outcome is unknown. */
export class RequestRefusedError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "RequestRefusedError";
    }
}
