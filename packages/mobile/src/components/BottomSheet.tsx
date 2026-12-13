import { useEffect, useRef, type ReactNode } from "react";

export interface BottomSheetProps {
    open: boolean;
    onClose: () => void;
    title: string;
    subtitle?: string;
    headerActions?: ReactNode;
    children: ReactNode;
    fullHeight?: boolean;
    testId?: string;
}

export function BottomSheet({
    open,
    onClose,
    title,
    subtitle,
    headerActions,
    children,
    fullHeight = false,
    testId,
}: BottomSheetProps) {
    const dialogRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!open) return;
        const previouslyFocused = document.activeElement as HTMLElement | null;
        dialogRef.current?.focus();
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                event.preventDefault();
                onClose();
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => {
            window.removeEventListener("keydown", onKeyDown);
            previouslyFocused?.focus();
        };
    }, [open, onClose]);

    if (!open) return null;

    return (
        <div
            className="fixed inset-0 z-50 flex flex-col justify-end"
            style={{ backgroundColor: "var(--sheet-scrim)" }}
            onClick={(event) => {
                if (event.target === event.currentTarget) {
                    onClose();
                }
            }}>
            <div
                ref={dialogRef}
                tabIndex={-1}
                role="dialog"
                aria-modal="true"
                aria-label={title}
                data-testid={testId}
                className={`border-border bg-card text-card-foreground safe-pb-4 flex w-full flex-col rounded-t-2xl border-t shadow-2xl outline-none ${
                    fullHeight ? "h-[90dvh] max-h-[90dvh]" : "max-h-[88dvh]"
                }`}>
                <div className="flex justify-center pt-2.5 pb-1">
                    <span
                        aria-hidden="true"
                        className="bg-muted-foreground/35 h-1 w-9 rounded-full"
                    />
                </div>
                <div className="border-border/80 flex items-center justify-between gap-3 border-b px-4 pt-1 pb-3">
                    <div className="min-w-0">
                        <h2 className="text-foreground truncate text-base font-semibold">
                            {title}
                        </h2>
                        {subtitle ? (
                            <p className="text-muted-foreground truncate text-xs">{subtitle}</p>
                        ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                        {headerActions}
                        <button
                            type="button"
                            onClick={onClose}
                            aria-label={`Close ${title}`}
                            className="border-border bg-secondary text-secondary-foreground hover:bg-secondary/80 inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border px-2.5 text-sm font-medium">
                            Done
                        </button>
                    </div>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-3">{children}</div>
            </div>
        </div>
    );
}
