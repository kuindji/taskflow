import { supportsSdkMode, type AppSettings, type SdkAgentType } from "@taskflow/shared";

interface NewSessionAgentPartition {
    /** Installed SDK agents shown directly in the dialog (desktop toolbar favorites). */
    readonly primary: readonly SdkAgentType[];
    /** Remaining installed SDK agents hidden behind the "More" toggle. */
    readonly more: readonly SdkAgentType[];
    /** Default pre-selected agent from `primary` (null if `primary` is empty). */
    readonly defaultAgent: SdkAgentType | null;
    /** Default agent across all installed SDK agents (used when expanding "More"). */
    readonly fallbackAgent: SdkAgentType | null;
    /** The lone installed SDK agent, launched without the dialog; null when there are actions. */
    readonly autoLaunchAgent: SdkAgentType | null;
}

/**
 * Splits installed SDK agents into toolbar favorites (`primary`) and hidden (`more`) agents,
 * following desktop's `settings.general.favoriteAgents` setting.
 *
 * When exactly one SDK agent is installed, `autoLaunchAgent` is set so callers skip the picker,
 * unless the workspace has actions, which only the picker shows.
 * When `favoriteAgents` is explicitly empty (or contains no installed SDK agents) while two or
 * more SDK agents are installed, `primary` stays empty and every installed agent stays under
 * `more` rather than exposing them all.
 */
export function partitionNewSessionAgents(
    installed: readonly SdkAgentType[],
    settings: Pick<AppSettings, "general"> | null | undefined,
    hasActions = false,
): NewSessionAgentPartition {
    if (installed.length === 0) {
        return {
            primary: [],
            more: [],
            defaultAgent: null,
            fallbackAgent: null,
            autoLaunchAgent: null,
        };
    }

    const configured = settings?.general.defaultAgent;
    const configuredSdk =
        configured && supportsSdkMode(configured) && installed.includes(configured)
            ? configured
            : null;
    const fallbackAgent = configuredSdk ?? installed[0] ?? null;

    if (installed.length === 1) {
        const only = installed[0];
        return {
            primary: [only],
            more: [],
            defaultAgent: only,
            fallbackAgent: only,
            autoLaunchAgent: hasActions ? null : only,
        };
    }

    const favoriteAgents = settings?.general.favoriteAgents;
    let primary: SdkAgentType[];
    let more: SdkAgentType[];
    if (Array.isArray(favoriteAgents)) {
        const installedSet = new Set<SdkAgentType>(installed);
        const seen = new Set<SdkAgentType>();
        primary = [];
        for (const agent of favoriteAgents) {
            if (supportsSdkMode(agent) && installedSet.has(agent) && !seen.has(agent)) {
                seen.add(agent);
                primary.push(agent);
            }
        }
        more = installed.filter((agent) => !seen.has(agent));
    } else {
        primary = [...installed];
        more = [];
    }

    const defaultAgent =
        configuredSdk && primary.includes(configuredSdk) ? configuredSdk : (primary[0] ?? null);

    return {
        primary,
        more,
        defaultAgent,
        fallbackAgent,
        autoLaunchAgent: null,
    };
}
