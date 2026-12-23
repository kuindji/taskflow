import { attachmentDrafts } from "./attachment-drafts-store";
import { fullscreenHtmlRender } from "./html-render/fullscreen-render-store";
import { sessionUi } from "./session-ui-store";

/** Drops what the app keeps of a closed session besides its transcript. */
export function forgetSessionState(sessionKey: string): void {
    attachmentDrafts.disposeSession(sessionKey);
    fullscreenHtmlRender.closeForSession(sessionKey);
    sessionUi.clear(sessionKey);
}
