import { useMemo, useState, useRef, useCallback } from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { Tab } from "@/stores/session-store";
import { displaySessionStatus, isAgentType, shortTabLabel } from "@taskflow/shared";
import { useSessionStore } from "@/stores/session-store";
import { Button } from "@/components/ui/button";
import { StatusDot } from "@/components/ui/status-dot";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { cn } from "@/lib/utils";
import { tabVariants } from "./tab-constants";
import { KeyBadge } from "@/components/ui/key-badge";

interface TabItemProps {
    tab: Tab;
    isActive: boolean;
    index: number;
    cmdHeld: boolean;
    projectPath?: string | null;
    onTabClick: (tabId: string) => void;
    onTabClose: (tabId: string) => void;
    onTabRename: (tabId: string, newLabel: string) => void;
}

function AgentMarker() {
    return (
        <Tooltip>
            <TooltipTrigger asChild>
                <span
                    className="bg-primary mr-1 inline-block size-1.5 shrink-0 rounded-full"
                    aria-label="Agent connected"
                />
            </TooltipTrigger>
            <TooltipContent>Agent connected</TooltipContent>
        </Tooltip>
    );
}

function SdkTabTags({ pendingCount }: { pendingCount: number }) {
    return (
        <>
            <span className="border-border/70 bg-muted/80 text-muted-foreground rounded border px-1 text-[10px] leading-3.5 font-medium">
                SDK
            </span>
            {pendingCount > 0 && (
                <span
                    className="bg-warning/20 text-warning rounded-full px-1 text-[10px] leading-3.5 font-semibold"
                    aria-label={`${pendingCount} pending ${pendingCount === 1 ? "approval" : "approvals"}`}>
                    {pendingCount}
                </span>
            )}
        </>
    );
}

/** The tab's dot: an SDK session with open requests shows input. */
function useTabDisplayStatus(tab: Tab) {
    return useSessionStore((s) =>
        tab.sessionId
            ? displaySessionStatus(
                  s.sessionStatus[tab.sessionId],
                  tab.sessionMode,
                  s.pendingRequestsBySession[tab.sessionId]?.count ?? 0,
              )
            : undefined,
    );
}

/**
 * Static tab clone rendered inside DragOverlay (no sortable hooks).
 */
function TabItemOverlay({ tab, isActive }: { tab: Tab; isActive: boolean }) {
    const classes = cn(tabVariants({ type: tab.type, active: isActive }));
    const status = useTabDisplayStatus(tab);
    const pendingCount = useSessionStore((s) =>
        tab.sessionId ? (s.pendingRequestsBySession[tab.sessionId]?.count ?? 0) : 0,
    );

    return (
        <div className={classes}>
            {tab.sessionId && <StatusDot status={status} className="mr-1" />}
            {tab.agentConnected && <AgentMarker />}
            <span>{shortTabLabel(tab.label)}</span>
            {tab.sessionMode === "sdk" && <SdkTabTags pendingCount={pendingCount} />}
            <div className="ml-0.5 flex h-[18px] w-[18px] items-center justify-center">
                <PenIcon name="close" className="size-3 opacity-50" />
            </div>
        </div>
    );
}

function TabItem({
    tab,
    isActive,
    index,
    cmdHeld,
    projectPath,
    onTabClick,
    onTabClose,
    onTabRename,
}: TabItemProps) {
    const classes = useMemo(
        () => cn(tabVariants({ type: tab.type, active: isActive })),
        [tab.type, isActive],
    );
    const status = useTabDisplayStatus(tab);
    const pendingCount = useSessionStore((s) =>
        tab.sessionId ? (s.pendingRequestsBySession[tab.sessionId]?.count ?? 0) : 0,
    );

    const tooltipPath = useMemo(() => {
        if (!tab.filePath) return null;
        let path = tab.filePath;
        if (projectPath && path.startsWith(projectPath + "/")) {
            path = path.slice(projectPath.length + 1);
        }
        // Skip tooltip if the path is just the filename (same as tab label)
        if (path === tab.label) return null;
        return path;
    }, [tab.filePath, projectPath, tab.label]);

    const shownLabel = shortTabLabel(tab.label);
    const cutLabel = shownLabel === tab.label ? null : tab.label;

    const [isEditing, setIsEditing] = useState(false);
    const [editValue, setEditValue] = useState(tab.label);
    /** The name the input opened with. */
    const editStartRef = useRef(tab.label);
    const inputRef = useRef<HTMLInputElement>(null);

    const { attributes, listeners, setNodeRef, transform, transition } = useSortable({
        id: tab.id,
    });

    const sortableStyle = {
        transform: CSS.Transform.toString(transform),
        transition,
    };

    const commitRename = useCallback(() => {
        const trimmed = editValue.trim();
        setIsEditing(false);
        if (trimmed) {
            onTabRename(tab.id, trimmed);
        } else {
            setEditValue(tab.label);
        }
    }, [editValue, tab.label, tab.id, onTabRename]);

    const cancelRename = () => {
        setEditValue(tab.label);
        setIsEditing(false);
    };

    const tabElement = (
        <div
            ref={setNodeRef}
            style={sortableStyle}
            {...attributes}
            {...listeners}
            role="button"
            tabIndex={0}
            onClick={() => onTabClick(tab.id)}
            onKeyDown={(e) => {
                // Keys bubbling from the close button belong to the button.
                if (e.target !== e.currentTarget) return;
                if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onTabClick(tab.id);
                }
            }}
            className={classes}>
            {tab.sessionId && <StatusDot status={status} className="mr-1" />}
            {tab.agentConnected && <AgentMarker />}
            {isEditing ? (
                <input
                    ref={inputRef}
                    className="m-0 w-40 border-none bg-transparent p-0 text-sm text-inherit outline-none"
                    value={editValue}
                    onChange={(e) => setEditValue(e.target.value)}
                    onBlur={() => {
                        // Leaving the input as it was does not make "Claude" the chat's
                        // name: a generated one may still come. Enter does.
                        if (isAgentType(tab.type) && editValue === editStartRef.current) {
                            cancelRename();
                        } else {
                            commitRename();
                        }
                    }}
                    onFocus={(e) => e.target.select()}
                    onKeyDown={(e) => {
                        if (e.key === "Enter") {
                            e.preventDefault();
                            commitRename();
                        } else if (e.key === "Escape") {
                            e.preventDefault();
                            cancelRename();
                        }
                        e.stopPropagation();
                    }}
                    onClick={(e) => e.stopPropagation()}
                />
            ) : (
                <span
                    onDoubleClick={(e) => {
                        e.stopPropagation();
                        editStartRef.current = tab.label;
                        setEditValue(tab.label);
                        setIsEditing(true);
                        requestAnimationFrame(() => inputRef.current?.focus());
                    }}>
                    {shownLabel}
                </span>
            )}
            {tab.sessionMode === "sdk" && <SdkTabTags pendingCount={pendingCount} />}
            <div className="ml-0.5 flex h-[18px] w-[18px] items-center justify-center">
                {cmdHeld && index < 9 ? (
                    <KeyBadge number={index + 1} />
                ) : (
                    <Button
                        variant="ghost"
                        size="icon-sm"
                        className="h-4 w-4 p-0"
                        aria-label="Close tab"
                        onClick={(e) => {
                            e.stopPropagation();
                            onTabClose(tab.id);
                        }}>
                        <PenIcon name="close" className="size-3" />
                    </Button>
                )}
            </div>
        </div>
    );

    // Always wrapped: a name that arrives during a rename must not mount the input anew.
    return (
        <Tooltip delayDuration={500}>
            <TooltipTrigger asChild>{tabElement}</TooltipTrigger>
            {(cutLabel || tooltipPath) && !isEditing && (
                <TooltipContent side="bottom">
                    {cutLabel && <div>{cutLabel}</div>}
                    {tooltipPath && (
                        <div className={cn(cutLabel && "opacity-70")}>{tooltipPath}</div>
                    )}
                </TooltipContent>
            )}
        </Tooltip>
    );
}

export { TabItem, TabItemOverlay };
export type { TabItemProps };
