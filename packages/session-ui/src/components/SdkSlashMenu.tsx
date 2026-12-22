import { useLayoutEffect, useMemo, useRef } from "react";
import { Popover } from "radix-ui";
import { slashOptionId, type SlashMenuRow } from "../commands/slash-menu";
import { cn } from "../utils/cn";

interface SdkSlashMenuProps {
    /** The menu sits above this element, as wide as it. */
    anchor: HTMLElement;
    rows: readonly SlashMenuRow[];
    /** Index of the highlighted command in `rows`. */
    activeIndex: number;
    listboxId: string;
    /** Nothing to list yet: one "Loading commands…" row instead of the list. */
    loading: boolean;
    onPick: (name: string) => void;
    onHover: (index: number) => void;
}

/** Draws the `/` menu. The composer's textarea keeps the focus and handles the keys. */
export function SdkSlashMenu({
    anchor,
    rows,
    activeIndex,
    listboxId,
    loading,
    onPick,
    onHover,
}: SdkSlashMenuProps) {
    const anchorRef = useMemo(() => ({ current: anchor }), [anchor]);
    const scrollRef = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const scroller = scrollRef.current;
        if (!scroller) return;
        // For the first command, its heading comes into view too.
        if (rows.findIndex((row) => row.type === "command") === activeIndex) scroller.scrollTop = 0;
        else
            scroller
                .querySelector<HTMLElement>("[role='option'][aria-selected='true']")
                ?.scrollIntoView({ block: "nearest" });
    }, [activeIndex, rows]);

    const list = rows.map((row, index) => {
        if (row.type === "heading") {
            return (
                <div
                    key={`heading:${row.label}`}
                    role="presentation"
                    className="text-muted-foreground px-2.5 pt-1.5 pb-1 text-[10.5px] font-semibold tracking-wider uppercase">
                    {row.label}
                </div>
            );
        }
        const { name, argumentHint, description } = row.command;
        const active = index === activeIndex;
        return (
            <div
                key={`${index}:${name}`}
                id={slashOptionId(listboxId, index)}
                role="option"
                aria-selected={active}
                data-command={name}
                // Moving, not entering: rows that scroll under a resting pointer stay as they are.
                onMouseMove={() => {
                    if (!active) onHover(index);
                }}
                onClick={() => onPick(name)}
                className={cn(
                    "text-foreground flex h-8 cursor-pointer items-center gap-2 rounded-lg px-2.5 text-xs",
                    active &&
                        "ring-accent/35 bg-[color-mix(in_srgb,var(--accent)_16%,var(--card))] ring-1 ring-inset",
                )}>
                <span className="max-w-1/2 shrink-0 truncate font-medium">/{name}</span>
                {argumentHint ? (
                    <span className="text-muted-foreground max-w-1/4 shrink-0 truncate">
                        {argumentHint}
                    </span>
                ) : null}
                <span className="text-muted-foreground min-w-0 flex-1 truncate">{description}</span>
            </div>
        );
    });

    return (
        <Popover.Root open>
            <Popover.Anchor virtualRef={anchorRef} />
            <Popover.Portal>
                <Popover.Content
                    ref={scrollRef}
                    role="presentation"
                    side="top"
                    align="start"
                    sideOffset={8}
                    onOpenAutoFocus={(event) => event.preventDefault()}
                    onCloseAutoFocus={(event) => event.preventDefault()}
                    // Keeps the focus, and with it the menu, in the textarea.
                    onMouseDown={(event) => event.preventDefault()}
                    className="border-border bg-popover text-popover-foreground z-50 max-h-[min(16.5rem,var(--radix-popover-content-available-height))] w-(--radix-popover-trigger-width) overflow-y-auto rounded-xl border p-1 shadow-xl">
                    {loading ? (
                        <div role="status" className="text-muted-foreground px-2.5 py-2 text-xs">
                            Loading commands…
                        </div>
                    ) : (
                        <div id={listboxId} role="listbox" aria-label="Agent commands">
                            {list}
                        </div>
                    )}
                </Popover.Content>
            </Popover.Portal>
        </Popover.Root>
    );
}
