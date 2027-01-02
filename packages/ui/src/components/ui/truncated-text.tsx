import { useCallback, useRef, useState, type ReactNode } from "react";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

interface TruncatedTextProps extends React.HTMLAttributes<HTMLElement> {
    as?: React.ElementType;
    tooltipContent?: ReactNode;
    truncate?: boolean;
    tooltip?: boolean;
    tooltipSide?: React.ComponentProps<typeof TooltipContent>["side"];
    tooltipDelay?: number;
    tooltipClassName?: string;
}

function TruncatedText({
    as: Component = "span",
    className,
    children,
    tooltipContent,
    truncate = true,
    tooltip = false,
    tooltipSide,
    tooltipDelay,
    tooltipClassName,
    ...props
}: TruncatedTextProps) {
    const ref = useRef<HTMLElement>(null);
    const [tooltipOpen, setTooltipOpen] = useState(false);

    const handleOpenChange = useCallback((open: boolean) => {
        if (!open) {
            setTooltipOpen(false);
            return;
        }
        const el = ref.current;
        setTooltipOpen(el !== null && el.scrollWidth > el.clientWidth);
    }, []);

    if (!truncate) {
        return (
            <Component
                data-slot="truncated-text"
                className={cn("block min-w-0", className)}
                {...props}>
                {children}
            </Component>
        );
    }

    if (!tooltip) {
        return (
            <Component
                data-slot="truncated-text"
                className={cn("block min-w-0 truncate", className)}
                {...props}>
                {children}
            </Component>
        );
    }

    return (
        <Tooltip open={tooltipOpen} onOpenChange={handleOpenChange} delayDuration={tooltipDelay}>
            <TooltipTrigger asChild>
                <Component
                    ref={ref}
                    data-slot="truncated-text"
                    className={cn("block min-w-0 truncate", className)}
                    {...props}>
                    {children}
                </Component>
            </TooltipTrigger>
            <TooltipContent side={tooltipSide} className={tooltipClassName}>
                {tooltipContent ?? children}
            </TooltipContent>
        </Tooltip>
    );
}

export { TruncatedText };
