import AsyncStorage from "@react-native-async-storage/async-storage";

const LAST_MACHINE_KEY = "taskflow.lastMachineId";

/** The last machine is not a secret, so it stays a plain preference. */
export async function loadLastMachineId(): Promise<string | null> {
    try {
        return await AsyncStorage.getItem(LAST_MACHINE_KEY);
    } catch {
        return null;
    }
}

export async function saveLastMachineId(id: string | null): Promise<void> {
    if (id === null) await AsyncStorage.removeItem(LAST_MACHINE_KEY);
    else await AsyncStorage.setItem(LAST_MACHINE_KEY, id);
}
