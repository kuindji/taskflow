import { PenIcon } from "@/components/pen-icons/PenIcon";
import { Button } from "@/components/ui/button";

interface SidebarToolbarProps {
    onFlows: () => void;
    onSchedules: () => void;
    onLimits: () => void;
    onAppearance: () => void;
    onSettings: () => void;
}

function SidebarToolbar({
    onFlows,
    onSchedules,
    onLimits,
    onAppearance,
    onSettings,
}: SidebarToolbarProps) {
    return (
        <div className="flex items-center">
            <Button
                variant="ghost"
                size="icon-xs"
                onClick={onFlows}
                aria-label="Actions and Flows"
                tooltip="Actions and Flows"
                tooltipSide="bottom"
                className="[-webkit-app-region:no-drag]">
                <PenIcon name="workflow" className="h-3.5 w-3.5" />
            </Button>
            <Button
                variant="ghost"
                size="icon-xs"
                onClick={onSchedules}
                aria-label="Schedules"
                tooltip="Schedules"
                tooltipSide="bottom"
                className="[-webkit-app-region:no-drag]">
                <PenIcon name="date-time" className="h-3.5 w-3.5" />
            </Button>
            <Button
                variant="ghost"
                size="icon-xs"
                onClick={onLimits}
                aria-label="Limits"
                tooltip="Limits"
                tooltipSide="bottom"
                className="[-webkit-app-region:no-drag]">
                <PenIcon name="gauge" className="h-3.5 w-3.5" />
            </Button>
            <Button
                variant="ghost"
                size="icon-xs"
                onClick={onAppearance}
                aria-label="Appearance"
                tooltip="Appearance"
                tooltipSide="bottom"
                className="[-webkit-app-region:no-drag]">
                <PenIcon name="palette" className="h-3.5 w-3.5" />
            </Button>
            <Button
                variant="ghost"
                size="icon-xs"
                onClick={onSettings}
                aria-label="Settings"
                tooltip="Settings"
                tooltipSide="bottom"
                className="[-webkit-app-region:no-drag]">
                <PenIcon name="settings" className="h-3.5 w-3.5" />
            </Button>
        </div>
    );
}

export { SidebarToolbar };
