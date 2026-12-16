/** One paired machine: its HTTPS origin (`https://<magicdns>[:port]`) and bearer token. */
export interface MobileTarget {
    origin: string;
    token: string;
}

/** The parts of a fetch response the client reads; `expo/fetch` and the global fetch both fit. */
export interface FetchResponseLike {
    readonly ok: boolean;
    readonly status: number;
    /** `"opaqueredirect"` when a `redirect: "manual"` request was redirected. */
    readonly type?: string;
    json(): Promise<unknown>;
}

export interface FetchInitLike {
    method: "GET" | "POST";
    headers?: Record<string, string>;
    body?: string;
    cache?: "no-store";
    redirect?: "manual";
    signal?: AbortSignal;
}

export type FetchLike = (url: string, init: FetchInitLike) => Promise<FetchResponseLike>;
