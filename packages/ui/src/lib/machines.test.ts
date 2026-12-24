import { expect, test } from "bun:test";
import type { MachineState } from "@/stores/backend-store";
import { hasSeveralMachines } from "./machines";

const row = (id: string, changes: Partial<MachineState> = {}): MachineState => ({
    id,
    displayName: id,
    host: "",
    instanceId: "main",
    state: "attached",
    isLocal: id === "local",
    keepAttached: true,
    ...changes,
});

test("hasSeveralMachines follows what the user keeps attached", () => {
    const studio = row("studio");
    const detachedLocal = row("local", { state: "offline", keepAttached: false });
    expect(hasSeveralMachines([])).toBe(false);
    expect(hasSeveralMachines([row("local")])).toBe(false);
    // "Work as" a remote detaches this machine.
    expect(hasSeveralMachines([detachedLocal, studio])).toBe(false);
    expect(hasSeveralMachines([row("local"), studio])).toBe(true);
    expect(hasSeveralMachines([row("local"), row("studio", { state: "offline" })])).toBe(true);
});
