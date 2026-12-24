import { useSdkSessionStore } from "@taskflow/session-ui";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";

/** The unsent answer of a chat that has no input to show it in. */
export function UnsentText({ sessionKey }: { sessionKey: string }) {
    const text = useSdkSessionStore((s) => s.draftsBySession[sessionKey] ?? "");
    if (text.trim() === "") return null;
    return (
        <div data-unsent-text="" className="flex min-w-0 basis-full flex-col gap-1">
            <div className="flex items-center gap-1">
                <h3 className="min-w-0 flex-1 text-xs font-medium">Unsent answer</h3>
                <CopyButton value={text} size="xs" showLabel />
                <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => useSdkSessionStore.getState().setDraft(sessionKey, "")}>
                    Clear
                </Button>
            </div>
            <div className="border-foreground/11 bg-background/60 rounded-md border px-2.5 py-1.5">
                <p className="max-h-[8lh] overflow-y-auto text-sm break-words whitespace-pre-wrap select-text">
                    {text}
                </p>
            </div>
        </div>
    );
}
