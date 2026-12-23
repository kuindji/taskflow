import { create } from "zustand";
import type { RestartView } from "@taskflow/shared";
import { allowInput, blockInput } from "@/lib/input-block";

interface RestartState {
    /** What main last said about the restart. */
    view: RestartView;
    dialogOpen: boolean;
    /** The page is covered although main hasn't said yet that it restarts. */
    frozen: boolean;
    /** The page is covered while the data folder changes, which ends in a restart. */
    changingDataDir: boolean;
    /** The owner is asked whether the unsaved work may be lost. */
    asking: boolean;
    /** The restart that is asked about goes on without the list of chats. */
    withoutList: boolean;
    setDialogOpen(open: boolean): void;
    /** Restarts without waiting any longer, but asks first if unsaved work would be lost. */
    restartNow(options?: { withoutList: boolean }): void;
    /** The owner agreed to lose the unsaved work shown. */
    restartAnyway(): void;
    stopAsking(): void;
}

const IDLE: RestartView = {
    phase: "idle",
    reason: null,
    status: null,
    unsaved: { revision: 0, items: [] },
    confirmUnsaved: false,
    backendUnreachable: false,
    error: null,
};

export const useRestartStore = create<RestartState>((set, get) => {
    function force(confirmedRevision: number | null): void {
        const { withoutList } = get();
        set({ asking: false });
        window.taskflow?.forceRestart({ confirmedRevision, withoutList });
    }

    return {
        view: IDLE,
        dialogOpen: false,
        frozen: false,
        changingDataDir: false,
        asking: false,
        withoutList: false,
        setDialogOpen(dialogOpen) {
            set({ dialogOpen, asking: false });
        },
        restartNow({ withoutList } = { withoutList: false }) {
            const { view } = get();
            set({ withoutList });
            if (view.phase === "waiting" && view.unsaved.items.length > 0) set({ asking: true });
            else force(null);
        },
        restartAnyway() {
            force(get().view.unsaved.revision);
        },
        stopAsking() {
            set({ asking: false });
        },
    };
});

function receive(view: RestartView): void {
    useRestartStore.setState((state) => {
        const before = state.view;
        const started = before.phase === "idle" && view.phase !== "idle";
        const failed = before.error === null && view.error !== null;
        const asksAgain = !before.confirmUnsaved && view.confirmUnsaved;
        return {
            view,
            dialogOpen:
                view.phase !== "idle" && (state.dialogOpen || started || failed || asksAgain),
            asking: view.unsaved.items.length > 0 && (state.asking || asksAgain),
            ...(started && { withoutList: false }),
            ...(before.phase !== "idle" && view.phase === "idle" && { changingDataDir: false }),
        };
    });
}

export function isCovered({ view, frozen, changingDataDir }: RestartState): boolean {
    return frozen || changingDataDir || view.phase === "committing" || view.phase === "restarting";
}

useRestartStore.subscribe((state, before) => {
    if (isCovered(state) === isCovered(before)) return;
    if (isCovered(state)) blockInput();
    else allowInput();
});

/** Follows what main says about the restart, also after a reload. */
export function startRestartSync(): () => void {
    const bridge = window.taskflow;
    if (!bridge) return () => {};
    let received = false;
    let stopped = false;
    const offView = bridge.onRestartView((view) => {
        received = true;
        receive(view);
    });
    const offOpen = bridge.onOpenRestartDialog(() => {
        useRestartStore.getState().setDialogOpen(true);
    });
    bridge
        .getRestartView()
        .then((view) => {
            if (!received && !stopped) receive(view);
        })
        .catch((error: unknown) => console.error("[restart] Couldn't get its state:", error));
    return () => {
        stopped = true;
        offView();
        offOpen();
    };
}
