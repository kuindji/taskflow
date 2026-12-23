import { DEFAULT_PHONE_ALERT_SETTINGS, type PhoneAlertSettings } from "@taskflow/shared";

interface AlertSettingsStore {
    /** Everything off until loaded, so a device with alerts off never flashes one at launch. */
    get(): PhoneAlertSettings;
    isLoaded(): boolean;
    subscribe(listener: () => void): () => void;
    load(): Promise<void>;
    /** Applies at once; a load still running doesn't undo it. */
    set(patch: Partial<PhoneAlertSettings>): void;
}

const NOTHING: PhoneAlertSettings = { enabled: false, requests: false, finished: false };

/** The notification switches of this device. */
export function createAlertSettings(storage: {
    /** Leaves out what this device never changed. */
    load(): Promise<Partial<PhoneAlertSettings>>;
    save(patch: Partial<PhoneAlertSettings>): Promise<void>;
}): AlertSettingsStore {
    let value = NOTHING;
    let loaded = false;
    /** Set in this run, so newer than anything the load brings. */
    let changed: Partial<PhoneAlertSettings> = {};
    const listeners = new Set<() => void>();
    const update = (next: PhoneAlertSettings) => {
        value = next;
        for (const listener of listeners) listener();
    };
    return {
        get: () => value,
        isLoaded: () => loaded,
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        async load() {
            const stored = await storage.load().catch(() => ({}));
            loaded = true;
            update({ ...DEFAULT_PHONE_ALERT_SETTINGS, ...stored, ...changed });
        },
        set(patch) {
            changed = { ...changed, ...patch };
            update({ ...value, ...patch });
            storage.save(patch).catch((err: unknown) => {
                console.warn("[taskflow] couldn't save the notification settings", err);
            });
        },
    };
}
