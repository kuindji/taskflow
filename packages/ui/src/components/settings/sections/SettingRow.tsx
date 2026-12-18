import { PenIcon } from "@/components/pen-icons/PenIcon";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

interface SettingRowProps {
    label: string;
    hint?: string;
    children: React.ReactNode;
    className?: string;
}

function SettingRow({ label, hint, children, className }: SettingRowProps) {
    return (
        <div
            className={cn(
                "hover:bg-island-base flex min-w-0 items-center justify-between gap-3 rounded-md transition-colors",
                className,
            )}>
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
                <div className="text-secondary-foreground min-w-0 truncate text-[13px] font-medium">
                    {label}
                </div>
                {hint && (
                    <Tooltip>
                        <TooltipTrigger>
                            <PenIcon
                                name="info"
                                className="text-muted-foreground h-3 w-3 shrink-0"
                            />
                        </TooltipTrigger>
                        <TooltipContent side="top">{hint}</TooltipContent>
                    </Tooltip>
                )}
            </div>
            <div className="min-w-0 shrink-0">{children}</div>
        </div>
    );
}

export { SettingRow };
export type { SettingRowProps };
