import { useMarkdownInputStore } from "@/stores/markdown-input-store";
import { findSessionTab, useSessionStore } from "@/stores/session-store";
import { setUnsavedWork, unsavedId } from "./unsaved-work";

/** Text in a terminal's Markdown input box holds a restart, as long as a tab shows the session. */
export function startUnsavedInputs(): () => void {
    const reported = new Map<string, { buffer: string; label: string }>();

    function update(): void {
        const { editors } = useMarkdownInputStore.getState();
        for (const sessionId of new Set([...reported.keys(), ...Object.keys(editors)])) {
            const buffer = editors[sessionId]?.buffer ?? "";
            const found = buffer.trim() === "" ? null : findSessionTab(sessionId);
            const id = unsavedId({ kind: "input", sessionId });
            if (!found) {
                if (reported.delete(sessionId)) setUnsavedWork(id, null);
                continue;
            }
            const { label } = found.tab;
            const before = reported.get(sessionId);
            if (before?.buffer === buffer && before.label === label) continue;
            reported.set(sessionId, { buffer, label });
            setUnsavedWork(id, `Input for ${label}`);
        }
    }

    update();
    const offInputs = useMarkdownInputStore.subscribe((state, before) => {
        if (state.editors !== before.editors) update();
    });
    const offTabs = useSessionStore.subscribe((state, before) => {
        if (state.tabsByWorkspace !== before.tabsByWorkspace) update();
    });
    return () => {
        offInputs();
        offTabs();
        for (const sessionId of reported.keys()) {
            setUnsavedWork(unsavedId({ kind: "input", sessionId }), null);
        }
    };
}
