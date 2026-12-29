import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isUnsupportedRequest, MSG } from "@taskflow/shared";
import type {
    GitBranchesPayload,
    GitBranchesResult,
    GitBranchState,
    GitBranchStatesPayload,
    GitBranchStatesResult,
} from "@taskflow/shared";
import { onEvent, sendRequest } from "@/lib/connection-registry";

interface LoadedBranches {
    status: "loading" | "ready" | "unsupported" | "error";
    result: GitBranchesResult | null;
    /** Why the last question failed; the list from before it stays. */
    error: string | null;
    /** Asking origin. */
    refreshing: boolean;
}

export interface BranchesView extends LoadedBranches {
    refresh(): void;
}

const NOTHING_LOADED: LoadedBranches = {
    status: "loading",
    result: null,
    error: null,
    refreshing: false,
};

/**
 * A project's branches: first as its machine knows them, then again after asking origin. They
 * reload when `reloadKey` or the machine's refs change. Null project: nothing is asked.
 */
export function useBranches(
    project: { backendId: string; id: string } | null,
    reloadKey?: string,
): BranchesView {
    const backendId = project?.backendId ?? null;
    const projectId = project?.id ?? null;
    const key = JSON.stringify([backendId, projectId]);
    const [loaded, setLoaded] = useState({ key, branches: NOTHING_LOADED });
    const askRef = useRef<((fetch: boolean) => void) | null>(null);

    useEffect(() => {
        if (!backendId || !projectId) return;
        let closed = false;
        let asked = 0;
        let answered = 0;
        let lastFetch = 0;
        let fetchesDone = 0;
        // From the last fetch: an answer without one doesn't say.
        let originReached: boolean | null = null;
        let originAnswered = 0;

        const update = (change: (current: LoadedBranches) => Partial<LoadedBranches>) => {
            setLoaded((current) => {
                const branches = current.key === key ? current.branches : NOTHING_LOADED;
                return { key, branches: { ...branches, ...change(branches) } };
            });
        };

        /** Whether the machine answered with a list. */
        const ask = async (fetch: boolean): Promise<boolean> => {
            const question = ++asked;
            const fetchesBefore = fetchesDone;
            if (fetch) {
                lastFetch = question;
                update(() => ({ refreshing: true }));
            }
            try {
                const payload: GitBranchesPayload = { projectId, fetch };
                const result = await sendRequest<GitBranchesResult>(
                    backendId,
                    MSG.GIT_BRANCHES,
                    payload,
                );
                if (closed) return false;
                const overlapsFetch = fetchesDone !== fetchesBefore;
                if (fetch) {
                    fetchesDone++;
                    if (question > originAnswered) {
                        originAnswered = question;
                        originReached = result.originReached;
                    }
                }
                if (question > answered && (fetch || !overlapsFetch)) {
                    answered = question;
                    update(() => ({
                        status: "ready",
                        result: { ...result, originReached },
                        error: null,
                    }));
                } else if (fetch || question > answered) {
                    // A fetch and a reload overlapped, so the reload may have read the refs
                    // from before the fetch.
                    void ask(false);
                }
                return true;
            } catch (error) {
                if (closed || question < answered) return false;
                update((current) =>
                    current.result
                        ? { error: messageOf(error) }
                        : {
                              status: isUnsupportedRequest(error, MSG.GIT_BRANCHES)
                                  ? "unsupported"
                                  : "error",
                              error: messageOf(error),
                          },
                );
                return false;
            } finally {
                if (!closed && question === lastFetch) update(() => ({ refreshing: false }));
            }
        };

        askRef.current = (fetch) => void ask(fetch);
        void ask(false).then((isListed) => {
            if (isListed && !closed && lastFetch === 0) void ask(true);
        });
        const offChanged = onEvent(MSG.GIT_REPO_REFS_CHANGED, (_payload, changedId) => {
            if (changedId === backendId) void ask(false);
        });
        return () => {
            closed = true;
            askRef.current = null;
            offChanged();
            // The same project can be shown again later; its list would be old by then.
            setLoaded({ key, branches: NOTHING_LOADED });
        };
    }, [backendId, projectId, key]);

    const lastReloadKey = useRef(reloadKey);
    useEffect(() => {
        if (lastReloadKey.current === reloadKey) return;
        lastReloadKey.current = reloadKey;
        askRef.current?.(false);
    }, [reloadKey]);

    const refresh = useCallback(() => askRef.current?.(true), []);
    const branches = loaded.key === key ? loaded.branches : NOTHING_LOADED;
    return useMemo(() => ({ ...branches, refresh }), [branches, refresh]);
}

const NO_STATES: Record<string, GitBranchState> = {};

/**
 * The list of `view` with the branches' states, which are asked for after every list and come
 * later. They bring the list they were read with, and that one is shown then: a state must never
 * sit beside another commit.
 */
export function useBranchStates(
    project: { backendId: string; id: string },
    view: BranchesView,
): { result: GitBranchesResult | null; states: Record<string, GitBranchState> } {
    const { backendId, id: projectId } = project;
    const list = view.result;
    const [answered, setAnswered] = useState<{
        list: GitBranchesResult;
        answer: GitBranchStatesResult;
    } | null>(null);

    useEffect(() => {
        if (!list?.isGitRepo) return;
        let closed = false;
        const payload: GitBranchStatesPayload = { projectId };
        sendRequest<GitBranchStatesResult>(backendId, MSG.GIT_BRANCH_STATES, payload).then(
            (answer) => {
                if (!closed) setAnswered({ list, answer });
            },
            // The rows are useful without them.
            () => {},
        );
        return () => {
            closed = true;
        };
    }, [backendId, projectId, list]);

    return useMemo(() => {
        if (!list || !answered) return { result: list, states: NO_STATES };
        const { answer } = answered;
        if (answered.list !== list) return { result: list, states: statesStillTrue(answer, list) };
        // Reading the states doesn't ask origin.
        return { result: { ...answer, originReached: list.originReached }, states: answer.states };
    }, [list, answered]);
}

/** The states from before that hold for a newer list: of branches where no commit has changed. */
function statesStillTrue(
    before: GitBranchStatesResult,
    now: GitBranchesResult,
): Record<string, GitBranchState> {
    const commitsBefore = new Map(before.branches.map((b) => [b.name, `${b.local} ${b.origin}`]));
    const same = new Set(
        now.branches
            .filter((b) => commitsBefore.get(b.name) === `${b.local} ${b.origin}`)
            .map((b) => b.name),
    );
    if (!now.base || now.base !== before.base || !same.has(now.base)) return NO_STATES;
    return Object.fromEntries(Object.entries(before.states).filter(([name]) => same.has(name)));
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
