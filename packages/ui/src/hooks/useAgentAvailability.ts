import { useState, useEffect } from "react";
import { MSG } from "@taskflow/shared";
import type { AgentAvailability, AgentListResponse, AgentType } from "@taskflow/shared";
import { onBackendReady } from "@/lib/backend-ready";
import { onEvent, sendRequest } from "@/lib/connection-registry";
import { createPerBackendCache } from "@/lib/per-backend-cache";

const emptyAgents: AgentAvailability[] = [];

const agentCache = createPerBackendCache(
    (backendId) =>
        sendRequest<AgentListResponse>(backendId, MSG.AGENTS_LIST, {}).then((res) => res.agents),
    "agent-cache",
);

// A machine coming back may be a restarted backend with a different list. Registered at import, before
// any hook's ready handler, so the hooks below read the fresh list.
onBackendReady((backendId) => agentCache.invalidate(backendId));

// An update of an agent's CLI changes the list; the broadcast carries the new one.
// Registered at import for the same reason.
onEvent(MSG.AGENTS_LIST, (payload, backendId) =>
    agentCache.set(backendId, (payload as AgentListResponse).agents),
);

/** The agents installed on `backendId`, the machine that would run them. */
export function useAgentAvailability(backendId: string | null): AgentAvailability[] {
    const [agents, setAgents] = useState<AgentAvailability[]>(
        () => (backendId ? agentCache.peek(backendId) : null) ?? emptyAgents,
    );

    useEffect(() => {
        if (!backendId) {
            setAgents(emptyAgents);
            return;
        }
        let cancelled = false;
        // A list that was broadcast during the fetch is newer than its answer.
        const show = (fetched: AgentAvailability[]) => {
            if (!cancelled) setAgents(agentCache.peek(backendId) ?? fetched);
        };
        show(emptyAgents);
        const read = () => agentCache.get(backendId).then(show, () => show(emptyAgents));
        void read();
        const offChanged = onEvent(MSG.AGENTS_LIST, (_payload, changedId) => {
            if (changedId === backendId) show(emptyAgents);
        });
        const offReady = onBackendReady((readyId) => {
            if (readyId === backendId) void read();
        });
        return () => {
            cancelled = true;
            offReady();
            offChanged();
        };
    }, [backendId]);

    return agents;
}

export function isAgentAvailable(agents: AgentAvailability[], type: AgentType): boolean {
    const agent = agents.find((a) => a.type === type);
    return agent?.available ?? true;
}
