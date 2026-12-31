import type { Env } from "../src/env";
import { createRelay } from "../src/relay";
import { APPLE_HEADER, ROOT_HEADER } from "./helpers";

/** The relay with a root and an Apple the request names. Only `smoke.ts` runs it. */
const worker = {
    fetch(request: Request, env: Env): Promise<Response> {
        const attestationRoot = atob(request.headers.get(ROOT_HEADER) ?? "");
        const apple = request.headers.get(APPLE_HEADER) ?? "";
        return createRelay({
            fetch: (url, init) => fetch(apple + new URL(url).pathname, init),
            now: Date.now,
            attestationRoot,
        }).fetch(request, env);
    },
};
export default worker;
