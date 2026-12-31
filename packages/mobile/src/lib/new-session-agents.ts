import { getInstalledSdkAgents } from "@taskflow/mobile-core";
import {
    ALL_AGENT_TYPES,
    type AgentAvailability,
    type AgentType,
    type AppSettings,
} from "@taskflow/shared";

interface NewSessionAgentPartition<T extends AgentType> {
    /** Agents shown directly in the dialog (desktop toolbar favorites). */
    readonly primary: readonly T[];
    /** Remaining agents hidden behind the "More" toggle. */
    readonly more: readonly T[];
    /** Default pre-selected agent from `primary` (null if `primary` is empty). */
    readonly defaultAgent: T | null;
    /** Default agent across all of them (used when expanding "More"). */
    readonly fallbackAgent: T | null;
}

/** The installed agents this app can start. Without terminals, only those with a chat. */
export function getStartableAgents(
    agents: readonly AgentAvailability[],
    terminalsSupported: boolean,
): AgentType[] {
    if (!terminalsSupported) return getInstalledSdkAgents(agents);
    return ALL_AGENT_TYPES.filter((type) =>
        agents.some((agent) => agent.type === type && agent.available),
    );
}

/**
 * Splits installed agents into toolbar favorites (`primary`) and hidden (`more`) agents,
 * following desktop's `settings.general.favoriteAgents` setting.
 *
 * A lone installed agent is always `primary`. When `favoriteAgents` is explicitly empty (or
 * contains no installed agent) while two or more are installed, `primary` stays empty and every
 * installed agent stays under `more` rather than exposing them all.
 */
export function partitionNewSessionAgents<T extends AgentType>(
    installed: readonly T[],
    settings: Pick<AppSettings, "general"> | null | undefined,
): NewSessionAgentPartition<T> {
    const configured = settings?.general.defaultAgent;
    const configuredAgent = installed.find((agent) => agent === configured) ?? null;
    const fallbackAgent = configuredAgent ?? installed[0] ?? null;

    const favoriteAgents = settings?.general.favoriteAgents;
    const primary =
        installed.length > 1 && Array.isArray(favoriteAgents)
            ? [...new Set(favoriteAgents)].flatMap(
                  (agent) => installed.find((t) => t === agent) ?? [],
              )
            : [...installed];
    return {
        primary,
        more: installed.filter((agent) => !primary.includes(agent)),
        defaultAgent:
            configuredAgent && primary.includes(configuredAgent)
                ? configuredAgent
                : (primary[0] ?? null),
        fallbackAgent,
    };
}
