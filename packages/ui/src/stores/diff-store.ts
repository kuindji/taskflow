import { useEffect, useEffectEvent } from "react";
import { create } from "zustand";
import type { ChangeStatsEvent, Project, Task } from "@taskflow/shared";
import { MSG } from "@taskflow/shared";
import { onEvent } from "@/lib/connection-registry";
import { registerBackendReset } from "./store-reset";

export interface DiffStats {
    additions: number;
    deletions: number;
}

interface DiffStore {
    statsByProject: Record<string, DiffStats | null>;
    diffDisabledByProject: Record<string, boolean>;
    commitDisabledByProject: Record<string, boolean>;
    hasChangesByProject: Record<string, boolean>;
    branchByProject: Record<string, string | null>;
    aheadByProject: Record<string, number>;
    behindByProject: Record<string, number>;
}

export const useDiffStore = create<DiffStore>(() => ({
    statsByProject: {},
    diffDisabledByProject: {},
    commitDisabledByProject: {},
    hasChangesByProject: {},
    branchByProject: {},
    aheadByProject: {},
    behindByProject: {},
}));

/**
 * The target a workspace's repository reports changes under: a worktree task's own (a subtask
 * shares its parent's worktree, tracked under the parent's id), else its project's.
 */
export function changeTargetId(
    task: Pick<Task, "id" | "parentId" | "worktree"> | null | undefined,
    project: Pick<Project, "id"> | null | undefined,
): string | undefined {
    if (!task?.worktree.enabled || !task.worktree.path) return project?.id;
    return task.parentId ?? task.id;
}

/** A request for a workspace's Changes pane to show one file's diff. */
export interface ChangesFocusRequest {
    /** Absolute, as the backend spells it; the pane matches it to a Git status entry. */
    filePath: string;
    seq: number;
}

/**
 * Pending focus requests by base workspace key. The Changes tab unmounts while
 * hidden and may sit in either split pane, so the request waits here until a
 * mounted pane handles it.
 */
const useChangesFocusStore = create<Record<string, ChangesFocusRequest>>(() => ({}));
let changesFocusSeq = 0;

export function focusChangesFile(workspaceKey: string, filePath: string): void {
    changesFocusSeq += 1;
    useChangesFocusStore.setState({ [workspaceKey]: { filePath, seq: changesFocusSeq } });
}

export function useChangesFocusRequest(workspaceKey: string): ChangesFocusRequest | undefined {
    return useChangesFocusStore((state) => state[workspaceKey]);
}

/** Drops the request once handled, unless a newer one replaced it meanwhile. */
export function clearChangesFocus(workspaceKey: string, seq: number): void {
    useChangesFocusStore.setState((state) => {
        if (state[workspaceKey]?.seq !== seq) return state;
        return without(state, new Set([workspaceKey]));
    }, true);
}

/** Calls `onChange` each time the backend reports new change stats for `targetId`. */
export function useChangeStatsUpdates(targetId: string | undefined, onChange: () => void): void {
    const handleChange = useEffectEvent(onChange);
    useEffect(() => {
        if (!targetId) return;
        return onEvent(MSG.GIT_CHANGE_STATS, (payload) => {
            if ((payload as ChangeStatsEvent).targetId === targetId) handleChange();
        });
    }, [targetId]);
}

/**
 * The machine that reported each target. The maps stay flat — target ids are
 * project and task UUIDs, which cannot collide across machines — but a detach
 * must know which keys were that machine's.
 */
const ownerByTarget = new Map<string, string>();

function without<V>(map: Record<string, V>, keys: Set<string>): Record<string, V> {
    return Object.fromEntries(Object.entries(map).filter(([key]) => !keys.has(key)));
}

/** Every map rebuilt without `targetIds`. */
function omitKeys(state: DiffStore, targetIds: string[]): DiffStore {
    const keys = new Set(targetIds);
    return {
        statsByProject: without(state.statsByProject, keys),
        diffDisabledByProject: without(state.diffDisabledByProject, keys),
        commitDisabledByProject: without(state.commitDisabledByProject, keys),
        hasChangesByProject: without(state.hasChangesByProject, keys),
        branchByProject: without(state.branchByProject, keys),
        aheadByProject: without(state.aheadByProject, keys),
        behindByProject: without(state.behindByProject, keys),
    };
}

// Module-level listener — runs once when the module is imported
const _unsubChangeStats = onEvent(MSG.GIT_CHANGE_STATS, (payload, backendId) => {
    const { targetId, stats } = payload as ChangeStatsEvent;

    if (stats === null) {
        // Target was untracked — clear entry
        ownerByTarget.delete(targetId);
        useDiffStore.setState((state) => omitKeys(state, [targetId]));
        return;
    }

    ownerByTarget.set(targetId, backendId);
    const diffStats: DiffStats | null =
        stats.additions === 0 && stats.deletions === 0
            ? null
            : {
                  additions: stats.additions,
                  deletions: stats.deletions,
              };

    useDiffStore.setState((state) => {
        const prevStats = state.statsByProject[targetId];
        const statsChanged =
            !(targetId in state.statsByProject) ||
            prevStats?.additions !== diffStats?.additions ||
            prevStats?.deletions !== diffStats?.deletions ||
            (prevStats === null) !== (diffStats === null);
        const diffDisabledChanged = state.diffDisabledByProject[targetId] !== stats.diffDisabled;
        const commitDisabledChanged =
            state.commitDisabledByProject[targetId] !== stats.commitDisabled;
        const hasChangesChanged = state.hasChangesByProject[targetId] !== stats.hasChanges;
        const branchChanged = state.branchByProject[targetId] !== stats.branch;
        const aheadChanged = state.aheadByProject[targetId] !== stats.ahead;
        const behindChanged = state.behindByProject[targetId] !== stats.behind;

        if (
            !statsChanged &&
            !diffDisabledChanged &&
            !commitDisabledChanged &&
            !hasChangesChanged &&
            !branchChanged &&
            !aheadChanged &&
            !behindChanged
        ) {
            return state;
        }

        return {
            statsByProject: statsChanged
                ? { ...state.statsByProject, [targetId]: diffStats }
                : state.statsByProject,
            diffDisabledByProject: diffDisabledChanged
                ? { ...state.diffDisabledByProject, [targetId]: stats.diffDisabled }
                : state.diffDisabledByProject,
            commitDisabledByProject: commitDisabledChanged
                ? { ...state.commitDisabledByProject, [targetId]: stats.commitDisabled }
                : state.commitDisabledByProject,
            hasChangesByProject: hasChangesChanged
                ? { ...state.hasChangesByProject, [targetId]: stats.hasChanges }
                : state.hasChangesByProject,
            branchByProject: branchChanged
                ? { ...state.branchByProject, [targetId]: stats.branch }
                : state.branchByProject,
            aheadByProject: aheadChanged
                ? { ...state.aheadByProject, [targetId]: stats.ahead }
                : state.aheadByProject,
            behindByProject: behindChanged
                ? { ...state.behindByProject, [targetId]: stats.behind }
                : state.behindByProject,
        };
    });
});

registerBackendReset("diff-store", (backendId) => {
    const dropped = [...ownerByTarget.entries()]
        .filter(([, owner]) => owner === backendId)
        .map(([targetId]) => targetId);
    if (dropped.length === 0) return;
    for (const targetId of dropped) ownerByTarget.delete(targetId);
    useDiffStore.setState((state) => omitKeys(state, dropped));
});

if (import.meta.hot) {
    import.meta.hot.dispose(() => {
        _unsubChangeStats();
    });
}
