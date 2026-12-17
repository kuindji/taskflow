import { createHoldRegistry } from "../lib/hold-registry";

/** The app's single registry, so a session shown in two places keeps one subscription. */
export const sessionHolds = createHoldRegistry();
