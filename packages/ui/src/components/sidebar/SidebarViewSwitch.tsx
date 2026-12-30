import { PenIcon } from "@/components/pen-icons/PenIcon";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { SidebarView } from "@/stores/ui-store";

const VIEWS = [
    { view: "projects", icon: "folder-tree", label: "Show projects" },
    { view: "chats", icon: "chats", label: "Show chats" },
] as const;

/** Whether the sidebar lists the projects or the open chats. */
export function SidebarViewSwitch({
    view,
    onChange,
}: {
    view: SidebarView;
    onChange: (view: SidebarView) => void;
}) {
    return (
        <div
            role="group"
            aria-label="Sidebar view"
            className="border-foreground/11 flex h-6 items-center rounded-md border p-px">
            {VIEWS.map(({ view: value, icon, label }) => (
                <Button
                    key={value}
                    variant={value === view ? "secondary" : "ghost"}
                    size="icon-xs"
                    aria-label={label}
                    aria-pressed={value === view}
                    tooltip={label}
                    tooltipSide="bottom"
                    onClick={() => onChange(value)}
                    className={cn(
                        "h-5 w-7 rounded-[4px] [-webkit-app-region:no-drag]",
                        value !== view && "text-muted-foreground",
                    )}>
                    <PenIcon name={icon} className="size-3.5" />
                </Button>
            ))}
        </div>
    );
}
