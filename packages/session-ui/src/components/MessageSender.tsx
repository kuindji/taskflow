import { useReducer } from "react";
import type { SdkMessageSender } from "@taskflow/shared";
import { useSessionMedia } from "../media/media-context";

/** Names the agent that wrote a message, above its bubble; opens that chat while it is open. */
export function MessageSender({ sender }: { sender: SdkMessageSender }) {
    const chatOpener = useSessionMedia()?.host.chatOpener;
    // Nothing tells when a chat opens or closes, so the name asks again when it is reached.
    const [, askAgain] = useReducer((count: number) => count + 1, 0);
    const isOpen = Boolean(chatOpener?.(sender.sessionId));
    const name = `from ${sender.label}`;

    return (
        <div
            data-testid="sdk-message-sender"
            onPointerEnter={askAgain}
            className="text-muted-foreground flex max-w-[85%] min-w-0 px-1 text-xs">
            {isOpen ? (
                <button
                    type="button"
                    aria-label={`Open chat ${sender.label}`}
                    title={sender.label}
                    onClick={() => {
                        const open = chatOpener?.(sender.sessionId);
                        if (open) open();
                        // It has closed since: the name becomes plain text.
                        else askAgain();
                    }}
                    className="hover:text-foreground focus-visible:ring-ring flex min-w-0 items-center gap-1 rounded-sm transition-colors focus-visible:ring-2 focus-visible:outline-none">
                    <span className="truncate">{name}</span>
                    <svg
                        aria-hidden="true"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className="size-3 shrink-0">
                        <path d="M7 17 17 7" />
                        <path d="M8 7h9v9" />
                    </svg>
                </button>
            ) : (
                <span title={sender.label} className="truncate">
                    {name}
                </span>
            )}
        </div>
    );
}
