import { randomUUID } from "expo-crypto";

// `newLaunchId()` in `@taskflow/mobile-core` uses `globalThis.crypto.randomUUID`.
// Hermes on older iOS runtimes may omit it; fill it in from `expo-crypto` before app code runs.
const g = globalThis as { crypto?: { randomUUID?: () => string } };
if (typeof g.crypto?.randomUUID !== "function") {
    if (g.crypto && typeof g.crypto === "object") {
        g.crypto.randomUUID = randomUUID;
    } else {
        g.crypto = { randomUUID };
    }
}
