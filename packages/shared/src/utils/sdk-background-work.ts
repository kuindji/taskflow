import type { SdkBackgroundWork } from "../types/sdk";

export const NO_BACKGROUND_WORK: SdkBackgroundWork = { commands: 0, other: 0 };

export function hasBackgroundWork(work: SdkBackgroundWork | undefined): boolean {
    return work !== undefined && work.commands + work.other > 0;
}

/**
 * The work an agent waits for. Nothing links a dev server to the background command that runs
 * it, so each one takes one command off.
 */
export function withoutDevServers(work: SdkBackgroundWork, devServers: number): SdkBackgroundWork {
    return { commands: Math.max(0, work.commands - devServers), other: work.other };
}

function counted(count: number, noun: string): string {
    return `${count} background ${noun}${count === 1 ? "" : "s"}`;
}

/** E.g. `Waiting for 1 background command`; null when nothing runs. */
export function formatBackgroundWork(work: SdkBackgroundWork | undefined): string | null {
    if (!work || !hasBackgroundWork(work)) return null;
    const { commands, other } = work;
    if (other === 0) return `Waiting for ${counted(commands, "command")}`;
    if (commands === 0) return `Waiting for ${counted(other, "task")}`;
    return `Waiting for ${counted(commands + other, "task")}`;
}
