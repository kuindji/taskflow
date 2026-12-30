import { useEffect, useEffectEvent } from "react";
import { isDialogOpen, isEditableElement } from "@/lib/global-shortcuts";
import { useUIStore } from "@/stores/ui-store";
import type { ChatRow } from "../chat-rows";

/**
 * Keyboard navigation for the chat list, while the sidebar has the focus and navigation mode is
 * off: Cmd+Up and Cmd+Down open the row before and after the open one, Cmd+1-9 the row with that
 * number. The focus stays in the sidebar.
 */
function useChatListNavigation(
    rows: readonly ChatRow[],
    openSessionId: string | null,
    open: (row: ChatRow) => void,
): void {
    const onKeyDown = useEffectEvent((e: KeyboardEvent) => {
        if (!(e.metaKey || e.ctrlKey) || e.shiftKey) return;
        if (isDialogOpen() || isEditableElement(document.activeElement)) return;
        const { focusedPanel, navigationMode, setFocusedPanel } = useUIStore.getState();
        if (focusedPanel !== "sidebar" || navigationMode) return;

        let index: number;
        if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            const current = rows.findIndex((row) => row.sessionId === openSessionId);
            if (current === -1) index = 0;
            else index = e.key === "ArrowUp" ? current - 1 : current + 1;
        } else if (/^[1-9]$/.test(e.key) && !e.altKey) {
            index = Number(e.key) - 1;
        } else return;

        e.preventDefault();
        const row = rows[index];
        if (!row) return;
        open(row);
        setFocusedPanel("sidebar");
    });

    useEffect(() => {
        const listener = (e: KeyboardEvent) => onKeyDown(e);
        window.addEventListener("keydown", listener);
        return () => window.removeEventListener("keydown", listener);
    }, []);
}

export { useChatListNavigation };
