/** A server an agent started, found among the running processes. */
export interface DevServer {
    /** `<pid>-<start second>`, so a reused pid is another server. */
    id: string;
    pid: number;
    ports: number[];
    command: string;
    folder?: string;
    /** ISO timestamp. */
    startedAt: string;
    sessionId: string;
    /** Neither for the master workspace. */
    projectId?: string;
    taskId?: string;
}

export interface DevServerListResponse {
    devServers: DevServer[];
}

export interface DevServerStopPayload {
    id: string;
}

export type DevServerStopResult = { ok: true } | { ok: false; error: string };
