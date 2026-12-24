import AsyncStorage from "@react-native-async-storage/async-storage";

import { createDraftStorage } from "../lib/draft-storage";

const DEVICE_KEY = "taskflow.draft-device";

/** The unsent texts of every paired machine. */
export const draftStorage = createDraftStorage({ storage: AsyncStorage });

/** Tells the backend this phone from the owner's other devices. */
export async function loadDraftDeviceId(): Promise<string> {
    try {
        const known = await AsyncStorage.getItem(DEVICE_KEY);
        if (known) return known;
        const id = crypto.randomUUID();
        await AsyncStorage.setItem(DEVICE_KEY, id);
        return id;
    } catch (error) {
        console.warn("[taskflow] couldn't store this device's id", error);
        return crypto.randomUUID();
    }
}
