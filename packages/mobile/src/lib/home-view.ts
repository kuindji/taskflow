/** What the main screen lists. */
export type HomeView = "projects" | "chats";

interface HomeViewStore {
    /** Null until loaded, so the other view never flashes at launch. */
    get(): HomeView | null;
    subscribe(listener: () => void): () => void;
    load(): Promise<void>;
    /** Applies at once; a load still running doesn't undo it. */
    set(view: HomeView): void;
}

/** The view this device last chose. */
export function createHomeView(storage: {
    load(): Promise<HomeView>;
    save(view: HomeView): Promise<void>;
}): HomeViewStore {
    let value: HomeView | null = null;
    const listeners = new Set<() => void>();
    const update = (next: HomeView) => {
        value = next;
        for (const listener of listeners) listener();
    };
    return {
        get: () => value,
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        async load() {
            const stored = await storage.load().catch((): HomeView => "projects");
            if (value === null) update(stored);
        },
        set(view) {
            update(view);
            storage.save(view).catch((err: unknown) => {
                console.warn("[taskflow] couldn't save the main screen's view", err);
            });
        },
    };
}
