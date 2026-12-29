import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { GitBranch } from "@taskflow/shared";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { Input } from "@/components/ui/input";
import { popoverRow, popoverRowSelected } from "@/components/ui/overlay-styles";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { selectTriggerVariants } from "@/components/ui/select-trigger-variants";
import type { BranchesView } from "@/hooks/useBranches";
import { formatRelativeTimeInWords } from "@/lib/relative-time";
import { cn } from "@/lib/utils";

const NEW_BRANCH = "New branch";
const EMPTY_BRANCHES: GitBranch[] = [];

interface BranchPickerProps {
    /** Of the trigger, for its label. */
    id?: string;
    view: BranchesView;
    /** An existing branch; null for a new one. */
    value: string | null;
    onChange: (branch: string | null) => void;
}

/** Picks what a worktree task starts on: a new branch, or an existing one that is free. */
export function BranchPicker({ id, view, value, onChange }: BranchPickerProps) {
    const [open, setOpen] = useState(false);
    const [search, setSearch] = useState("");
    // The highlighted row by its branch, not its place: the list can change while it is open.
    // Undefined until there is a first row to highlight.
    const [highlighted, setHighlighted] = useState<string | null | undefined>(undefined);
    const [portalContainer, setPortalContainer] = useState<HTMLElement | null>(null);
    const containerRef = useRef<HTMLDivElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const listId = useId();

    // A dialog's focus trap and scroll lock leave only its own content usable.
    useEffect(() => {
        setPortalContainer(
            containerRef.current?.closest<HTMLElement>("[data-slot='dialog-content']") ?? null,
        );
    }, []);

    const branches = view.result?.branches ?? EMPTY_BRANCHES;
    const rows = useMemo(() => {
        const query = search.trim().toLowerCase();
        const free = branches.filter(
            (branch) => branch.hold === null && branch.name.toLowerCase().includes(query),
        );
        return query ? free : [null, ...free];
    }, [branches, search]);
    if (highlighted === undefined && rows.length > 0) setHighlighted(rows[0]?.name ?? null);
    // -1 when that branch is gone: Enter must not take another row for it.
    const activeIndex = rows.findIndex((row) => (row?.name ?? null) === highlighted);

    useEffect(() => {
        if (!open) return;
        const row = listRef.current?.querySelector("[data-highlighted]");
        row?.scrollIntoView({ block: "nearest" });
    }, [open, activeIndex, rows]);

    const handleOpenChange = (nextOpen: boolean) => {
        if (nextOpen) {
            setSearch("");
            setHighlighted(value);
        }
        setOpen(nextOpen);
    };

    const pick = (row: GitBranch | null) => {
        onChange(row?.name ?? null);
        setOpen(false);
    };

    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (rows.length === 0) return;
            const next = e.key === "ArrowDown" ? activeIndex + 1 : activeIndex - 1;
            const index = next < 0 ? rows.length - 1 : next % rows.length;
            setHighlighted(rows[index]?.name ?? null);
        } else if (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (activeIndex in rows) pick(rows[activeIndex]);
        }
    };

    const emptyText = rows.some((row) => row !== null) ? null : emptyListText(view);
    const note =
        view.result?.originReached === false
            ? "Could not reach origin"
            : view.status === "ready"
              ? view.error
              : null;

    return (
        <div ref={containerRef} className="min-w-0">
            <Popover open={open} onOpenChange={handleOpenChange}>
                <PopoverTrigger id={id} className={cn(selectTriggerVariants(), "w-full")}>
                    <span className="min-w-0 truncate">{value ?? NEW_BRANCH}</span>
                    <PenIcon name="chevron" turn="down" />
                </PopoverTrigger>
                <PopoverContent
                    container={portalContainer ?? undefined}
                    className="w-(--radix-popover-trigger-width) min-w-72 p-0">
                    <div className="border-foreground/11 border-b p-2">
                        <Input
                            role="combobox"
                            aria-label="Search branches"
                            aria-expanded
                            aria-controls={listId}
                            aria-activedescendant={
                                activeIndex in rows ? `${listId}-${activeIndex}` : undefined
                            }
                            placeholder="Search..."
                            value={search}
                            onChange={(e) => {
                                setSearch(e.target.value);
                                setHighlighted(undefined);
                            }}
                            onKeyDown={handleKeyDown}
                        />
                    </div>
                    <div
                        ref={listRef}
                        id={listId}
                        role="listbox"
                        aria-label="Branches"
                        className="max-h-60 overflow-y-auto p-1">
                        {rows.map((row, index) => {
                            const name = row?.name ?? null;
                            return (
                                <div
                                    key={name ?? ""}
                                    id={`${listId}-${index}`}
                                    role="option"
                                    aria-selected={name === value}
                                    data-highlighted={index === activeIndex ? "" : undefined}
                                    className={cn(
                                        popoverRow,
                                        "gap-2",
                                        index === activeIndex && popoverRowSelected,
                                    )}
                                    // The search keeps the focus, and with it the keyboard.
                                    onMouseDown={(e) => e.preventDefault()}
                                    onMouseMove={() => setHighlighted(name)}
                                    onClick={() => pick(row)}>
                                    <span className="min-w-0 flex-1 truncate">
                                        {name ?? NEW_BRANCH}
                                    </span>
                                    {row && (
                                        <span className="text-ansi-comment shrink-0">
                                            {`${row.local ? "local" : "origin"}, ${formatRelativeTimeInWords(row.committedAt)}`}
                                        </span>
                                    )}
                                    {name === value && (
                                        <PenIcon name="check" className="size-[13px] shrink-0" />
                                    )}
                                </div>
                            );
                        })}
                    </div>
                    {emptyText && (
                        <div className="text-ansi-comment px-3 py-2 text-xs">{emptyText}</div>
                    )}
                    {note && (
                        <div className="text-ansi-comment border-foreground/11 border-t px-3 py-2 text-xs">
                            {note}
                        </div>
                    )}
                </PopoverContent>
            </Popover>
        </div>
    );
}

/** Why no existing branch is listed. */
function emptyListText(view: BranchesView): string | null {
    if (view.status === "loading") return "Loading branches...";
    if (view.status === "unsupported") return "Update Taskflow on this machine to see its branches";
    if (view.status === "error") return view.error;
    return "No free branches found";
}
