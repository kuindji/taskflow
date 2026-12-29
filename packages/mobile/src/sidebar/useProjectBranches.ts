import { BRANCH_REQUEST_TIMEOUT_MS } from "@taskflow/mobile-core";
import type { SdkTransport } from "@taskflow/session-ui/core";
import { MSG, type GitBranchesPayload, type GitBranchesResult } from "@taskflow/shared";
import { useEffect, useState } from "react";

export interface ProjectBranches {
    /** Null before the first answer, and when the machine can't list branches. */
    result: GitBranchesResult | null;
    /** Asking origin. */
    refreshing: boolean;
    /** Why the last question failed; the list from before it stays. */
    error: string | null;
}

const NOTHING_LOADED: ProjectBranches = { result: null, refreshing: false, error: null };

/**
 * A project's branches: first as its machine knows them, then again after asking origin. Null
 * transport or project: nothing is asked.
 */
export function useProjectBranches(
    transport: SdkTransport | null,
    projectId: string | null,
): ProjectBranches {
    const [branches, setBranches] = useState(NOTHING_LOADED);

    useEffect(() => {
        if (!transport || !projectId) return;
        let run = 0;
        const load = async () => {
            const current = ++run;
            const ask = (fetch: boolean) => {
                const payload: GitBranchesPayload = { projectId, fetch };
                return transport.sendRequest<GitBranchesResult>(
                    MSG.GIT_BRANCHES,
                    payload,
                    BRANCH_REQUEST_TIMEOUT_MS,
                );
            };
            try {
                const known = await ask(false);
                if (current !== run) return;
                setBranches({ result: known, refreshing: known.isGitRepo, error: null });
                if (!known.isGitRepo) return;
                const fetched = await ask(true);
                if (current !== run) return;
                setBranches({ result: fetched, refreshing: false, error: null });
            } catch (error) {
                if (current !== run) return;
                const message = error instanceof Error ? error.message : String(error);
                setBranches(({ result }) => ({ result, refreshing: false, error: message }));
            }
        };
        void load();
        const offReconnect = transport.onReconnect?.(() => void load());
        return () => {
            run++;
            offReconnect?.();
            setBranches(NOTHING_LOADED);
        };
    }, [transport, projectId]);

    return branches;
}
