import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { unreachableText } from "@/components/sidebar/restart-texts";
import { Button } from "@/components/ui/button";
import { dialogTitle } from "@/components/ui/overlay-styles";
import { useRegisterOverlay } from "@/lib/overlay-registry";
import { cn } from "@/lib/utils";
import { isCovered, useRestartStore } from "@/stores/restart-store";

/** Covers the whole window for the last moments before a restart. */
export function RestartCover() {
    const covered = useRestartStore(isCovered);
    const { phase, reason, error, backendUnreachable } = useRestartStore((s) => s.view);
    const restartNow = useRestartStore((s) => s.restartNow);
    const ref = useRef<HTMLDivElement>(null);
    // Hosted browser views sit above the DOM; registering freezes them under the cover.
    useRegisterOverlay(ref, covered);
    // The cover itself, not its button: a key meant for the page must not press it.
    useLayoutEffect(() => {
        if (covered) ref.current?.focus();
    }, [covered]);

    if (!covered) return null;
    const committing = phase === "committing";
    const unreachable = committing && backendUnreachable;
    const stillRunning = error?.kind === "still-running";
    return createPortal(
        <div
            ref={ref}
            data-restart-cover=""
            role="alertdialog"
            aria-modal="true"
            aria-label="Restarting Taskflow"
            tabIndex={-1}
            className="bg-background/80 pointer-events-auto fixed inset-0 z-[100] flex items-center justify-center p-4 backdrop-blur-sm outline-none">
            <div className="dialog-size flex max-w-sm flex-col items-center gap-3 text-center">
                <div className={cn("text-foreground", dialogTitle)}>Restarting Taskflow…</div>
                {unreachable && (
                    <div className="text-muted-foreground text-sm">{unreachableText(reason)}</div>
                )}
                {stillRunning && (
                    <div className="text-destructive text-sm">
                        The old backend is still running.
                    </div>
                )}
                {(committing || stillRunning) && (
                    <div className="flex gap-2">
                        {committing && (
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={() => window.taskflow?.cancelRestart()}>
                                Cancel
                            </Button>
                        )}
                        {unreachable && (
                            <Button size="sm" onClick={() => restartNow()}>
                                Restart now
                            </Button>
                        )}
                        {stillRunning && (
                            <Button size="sm" onClick={() => restartNow()}>
                                Try again
                            </Button>
                        )}
                    </div>
                )}
            </div>
        </div>,
        document.body,
    );
}
