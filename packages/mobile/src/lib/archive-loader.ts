export interface ArchiveLoader {
    /** Loads archived tasks now, or joins the load already in flight. */
    refresh(): Promise<boolean>;
    /**
     * Called after every gated reconnect. The backend rewrites archived records without
     * broadcasting them, so while a task workspace is open the list is loaded again.
     */
    reconnected(workspaceOpen: boolean): void;
}

/** `load` resolves true on success, false when the request failed. */
export function createArchiveLoader(load: () => Promise<boolean>): ArchiveLoader {
    let inflight: Promise<boolean> | null = null;
    const refresh = (): Promise<boolean> => {
        inflight ??= load()
            .catch(() => false)
            .finally(() => {
                inflight = null;
            });
        return inflight;
    };
    return {
        refresh,
        reconnected(workspaceOpen) {
            if (workspaceOpen) void refresh();
        },
    };
}
