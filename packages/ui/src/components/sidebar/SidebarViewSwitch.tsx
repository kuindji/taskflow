import { PenIcon } from "@/components/pen-icons/PenIcon";
import { Button } from "@/components/ui/button";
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
        <div role="group" aria-label="Sidebar view" className="flex items-center gap-0.5">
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
                    className="[-webkit-app-region:no-drag]">
                    <PenIcon name={icon} className="h-3.5 w-3.5" />
                </Button>
            ))}
        </div>
    );
}
