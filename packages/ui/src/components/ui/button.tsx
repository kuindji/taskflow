import { notifyOverlaysChanged, useRegisterOverlay } from "@/lib/overlay-registry";
import * as React from "react";
import { useState, useRef, useEffect, useCallback } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { useFloating, offset, flip, shift, arrow, type Placement } from "@floating-ui/react";
import { createPortal } from "react-dom";

import { cn } from "@/lib/utils";
import { tooltipSurface } from "./overlay-styles";
import {
    isScrollSuppressed,
    registerTooltip,
    unregisterTooltip,
    mountManager,
    unmountManager,
    type TooltipRegistration,
} from "@/components/ui/tooltip-manager";

const buttonVariants = cva(
    "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md " +
        "text-xs font-medium whitespace-nowrap transition-colors duration-100 outline-none " +
        "focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 " +
        "disabled:pointer-events-none disabled:opacity-35 aria-invalid:border-destructive " +
        "aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 " +
        "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-(--control-icon,13px)",
    {
        variants: {
            variant: {
                // The hover mix is the one `deriveUiColors` keeps the text readable on.
                default:
                    "bg-accent text-accent-button-foreground hover:bg-[color-mix(in_srgb,var(--foreground)_10%,var(--accent))]",
                destructive:
                    "bg-destructive/10 text-destructive-text hover:bg-destructive/14 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40",
                outline: "border border-foreground/11 bg-transparent hover:bg-foreground/8",
                secondary: "bg-foreground/8 text-foreground hover:bg-foreground/13",
                ghost: "text-foreground/90 hover:bg-foreground/8 hover:text-foreground",
                transparent: "text-foreground/80 hover:bg-transparent",
                link: "text-primary underline-offset-4 hover:underline",
                sidebar: "text-muted-foreground hover:bg-muted hover:text-foreground",
            },
            size: {
                // Dialogs set the variables (`dialog-size`): there, both have the height of a field.
                default: "h-(--control-height,1.75rem) px-(--button-padding,0.75rem)",
                sm: "h-(--control-height,1.625rem) px-(--button-padding,0.625rem)",
                xs: "h-5.5 gap-1 px-2 text-[11px] leading-4 [&_svg:not([class*='size-'])]:size-3",
                icon: "size-(--control-height,1.75rem)",
                "icon-sm": "size-6.5",
                "icon-xs": "size-6 [&_svg:not([class*='size-'])]:size-3",
                "icon-2xs": "size-4 rounded-sm [&_svg:not([class*='size-'])]:size-2.5",
            },
        },
        defaultVariants: {
            variant: "default",
            size: "default",
        },
    },
);

type TooltipSide = "top" | "right" | "bottom" | "left";

const staticSideMap: Record<string, string> = {
    top: "bottom",
    right: "left",
    bottom: "top",
    left: "right",
};

/**
 * Renders tooltip content as a portal, positioned relative to a reference element.
 * Used internally by Button to avoid wrapping in Tooltip components
 * (which breaks Radix Slot composition with DropdownMenuTrigger, PopoverTrigger, etc.)
 */
function InlineTooltip({
    open,
    onClose,
    referenceEl,
    side = "top",
    sideOffset = 4,
    children,
}: {
    open: boolean;
    onClose: () => void;
    referenceEl: HTMLElement | null;
    side?: TooltipSide;
    sideOffset?: number;
    children: React.ReactNode;
}) {
    const [arrowEl, setArrowEl] = useState<HTMLDivElement | null>(null);
    const contentRef = useRef<HTMLElement | null>(null);
    const registrationRef = useRef<TooltipRegistration | null>(null);

    const {
        refs,
        floatingStyles,
        middlewareData,
        placement: computedPlacement,
        isPositioned,
    } = useFloating({
        open,
        placement: side as Placement,
        middleware: [
            offset(sideOffset),
            flip(),
            shift({ padding: 8 }),
            arrow({ element: arrowEl }),
        ],
        elements: { reference: referenceEl },
    });

    useRegisterOverlay(contentRef, open);
    useEffect(() => {
        if (open && isPositioned) notifyOverlaysChanged();
    }, [open, isPositioned, floatingStyles.transform, floatingStyles.top, floatingStyles.left]);

    useEffect(() => {
        mountManager();
        return () => unmountManager();
    }, []);

    useEffect(() => {
        if (open && referenceEl) {
            const reg: TooltipRegistration = {
                triggerEl: referenceEl,
                contentEl: contentRef.current,
                close: onClose,
            };
            registrationRef.current = reg;
            registerTooltip(reg);
            return () => unregisterTooltip(reg);
        }
        if (registrationRef.current) {
            unregisterTooltip(registrationRef.current);
            registrationRef.current = null;
        }
    }, [open, referenceEl, onClose]);

    if (!open) return null;

    const actualSide = computedPlacement.split("-")[0];
    const staticSide = staticSideMap[actualSide] ?? "top";
    const arrowX = middlewareData.arrow?.x;
    const arrowY = middlewareData.arrow?.y;

    return createPortal(
        <div
            ref={(el) => {
                refs.setFloating(el);
                contentRef.current = el;
            }}
            style={{
                ...floatingStyles,
                visibility: isPositioned ? "visible" : "hidden",
            }}
            className="pointer-events-none z-50 w-fit">
            <div className={tooltipSurface}>
                {children}
                <div
                    ref={setArrowEl}
                    className="bg-foreground fill-foreground absolute z-50 size-2.5 rotate-45 rounded-[2px]"
                    style={{
                        left: arrowX != null ? `${arrowX}px` : "",
                        top: arrowY != null ? `${arrowY}px` : "",
                        right: "",
                        bottom: "",
                        [staticSide]: "-4px",
                    }}
                />
            </div>
        </div>,
        document.body,
    );
}

function Button({
    className,
    variant = "default",
    size = "default",
    asChild = false,
    loading = false,
    tooltip,
    tooltipSide,
    disabled,
    children,
    ...props
}: React.ComponentProps<"button"> &
    VariantProps<typeof buttonVariants> & {
        asChild?: boolean;
        loading?: boolean;
        tooltip?: React.ReactNode;
        tooltipSide?: TooltipSide;
    }) {
    const [tooltipOpen, setTooltipOpen] = useState(false);
    // Stored as state (not a ref) so it can be read during render without
    // triggering the react-hooks/refs lint rule, and so that setting a new
    // target element triggers a re-render for correct tooltip positioning.
    const [tooltipTarget, setTooltipTarget] = useState<HTMLElement | null>(null);

    const closeTooltip = useCallback(() => setTooltipOpen(false), []);

    // Separate handled event handlers from the rest so we can merge tooltip
    // behavior without double-binding.
    const {
        onMouseEnter: propsOnMouseEnter,
        onMouseLeave: propsOnMouseLeave,
        onFocus: propsOnFocus,
        onBlur: propsOnBlur,
        onPointerDown: propsOnPointerDown,
        onClick: propsOnClick,
        ...restProps
    } = props;

    const handleMouseEnter = tooltip
        ? (e: React.MouseEvent<HTMLButtonElement>) => {
              setTooltipTarget(e.currentTarget);
              propsOnMouseEnter?.(e);
              if (!isScrollSuppressed()) setTooltipOpen(true);
          }
        : propsOnMouseEnter;

    const handleMouseLeave = tooltip
        ? (e: React.MouseEvent<HTMLButtonElement>) => {
              propsOnMouseLeave?.(e);
              setTooltipOpen(false);
          }
        : propsOnMouseLeave;

    const handleFocus = tooltip
        ? (e: React.FocusEvent<HTMLButtonElement>) => {
              setTooltipTarget(e.currentTarget);
              propsOnFocus?.(e);
              setTooltipOpen(true);
          }
        : propsOnFocus;

    const handleBlur = tooltip
        ? (e: React.FocusEvent<HTMLButtonElement>) => {
              propsOnBlur?.(e);
              setTooltipOpen(false);
          }
        : propsOnBlur;

    const handlePointerDown = tooltip
        ? (e: React.PointerEvent<HTMLButtonElement>) => {
              setTooltipOpen(false);
              propsOnPointerDown?.(e);
          }
        : propsOnPointerDown;

    const handleClick = tooltip
        ? (e: React.MouseEvent<HTMLButtonElement>) => {
              setTooltipOpen(false);
              propsOnClick?.(e);
          }
        : propsOnClick;

    const tooltipPortal =
        tooltip && tooltipOpen ? (
            <InlineTooltip
                open={tooltipOpen}
                onClose={closeTooltip}
                referenceEl={tooltipTarget}
                side={tooltipSide}>
                {tooltip}
            </InlineTooltip>
        ) : null;

    const sharedProps = {
        "data-slot": "button" as const,
        "data-variant": variant,
        "data-size": size,
        className: cn(buttonVariants({ variant, size, className })),
        onMouseEnter: handleMouseEnter,
        onMouseLeave: handleMouseLeave,
        onFocus: handleFocus,
        onBlur: handleBlur,
        onPointerDown: handlePointerDown,
        onClick: handleClick,
    };

    if (asChild) {
        return (
            <Slot.Root {...sharedProps} {...restProps}>
                {children}
            </Slot.Root>
        );
    }

    // For disabled buttons with tooltip, wrap in a span to receive mouse events
    // since the button itself has pointer-events: none when disabled.
    if (tooltip && (disabled || loading)) {
        return (
            <span
                className="inline-flex"
                onMouseEnter={(e) => {
                    setTooltipTarget(e.currentTarget);
                    if (!isScrollSuppressed()) setTooltipOpen(true);
                }}
                onMouseLeave={() => setTooltipOpen(false)}>
                <button {...sharedProps} {...restProps} disabled>
                    {loading && <PenIcon name="spinner" className="animate-spin" />}
                    {children}
                </button>
                {tooltipPortal}
            </span>
        );
    }

    return (
        <button {...sharedProps} {...restProps} disabled={disabled || loading}>
            {loading && <PenIcon name="spinner" className="animate-spin" />}
            {children}
            {tooltipPortal}
        </button>
    );
}

export { Button };
