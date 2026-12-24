import type { MachineState } from "@/stores/backend-store";

export function machineName(displayName: string, instanceId: string): string {
    return instanceId === "main" ? displayName : `${displayName} · ${instanceId}`;
}

/**
 * Whether the sidebar shows several machines. One that the user keeps attached counts while it
 * is offline too: its section stays.
 */
export function hasSeveralMachines(machines: readonly MachineState[]): boolean {
    return machines.filter(({ keepAttached }) => keepAttached).length > 1;
}
