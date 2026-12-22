interface AlertPreference {
    /** False until loaded, so a device with alerts off never flashes one at launch. */
    isEnabled(): boolean;
    subscribe(listener: () => void): () => void;
    load(): Promise<void>;
    /** Applies at once; a load still running doesn't undo it. */
    set(enabled: boolean): void;
}

/** "Show notifications": on unless this device stored off. */
export function createAlertPreference(storage: {
    load(): Promise<boolean | null>;
    save(enabled: boolean): Promise<void>;
}): AlertPreference {
    let value: boolean | null = null;
    const listeners = new Set<() => void>();
    const update = (next: boolean) => {
        value = next;
        for (const listener of listeners) listener();
    };
    return {
        isEnabled: () => value ?? false,
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        async load() {
            const stored = await storage.load().catch(() => null);
            if (value === null) update(stored ?? true);
        },
        set(enabled) {
            update(enabled);
            storage.save(enabled).catch((err: unknown) => {
                console.warn("[taskflow] couldn't save the notification setting", err);
            });
        },
    };
}
