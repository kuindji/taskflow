import { useOverlayRef } from "@/lib/overlay-registry";
import * as React from "react";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui";

import { cn } from "@/lib/utils";
import {
    MenuCloseContext,
    MenuTypeaheadContext,
    createClickableSubTriggerHandlers,
    createInteractiveSubContentHandlers,
    ensureModalityListeners,
    guardExternalMenuPopoverOutside,
    handleInteractivePanelKeyDown,
    useInteractivePanelFocusGuard,
    useMenuClose,
    useMenuTypeahead,
    useMenuTypeaheadTracker,
} from "./menu-shared";

function DropdownMenu({
    open,
    defaultOpen,
    onOpenChange,
    ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Root>) {
    ensureModalityListeners();
    const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen ?? false);
    const isControlled = open !== undefined;
    const resolvedOpen = isControlled ? open : uncontrolledOpen;

    const handleOpenChange = React.useCallback(
        (next: boolean) => {
            if (!isControlled) setUncontrolledOpen(next);
            onOpenChange?.(next);
        },
        [isControlled, onOpenChange],
    );

    const closeMenu = React.useCallback(() => {
        handleOpenChange(false);
    }, [handleOpenChange]);

    return (
        <MenuCloseContext.Provider value={closeMenu}>
            <DropdownMenuPrimitive.Root
                data-slot="dropdown-menu"
                open={resolvedOpen}
                onOpenChange={handleOpenChange}
                {...props}
            />
        </MenuCloseContext.Provider>
    );
}

function DropdownMenuTrigger({
    ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Trigger>) {
    return <DropdownMenuPrimitive.Trigger data-slot="dropdown-menu-trigger" {...props} />;
}

function DropdownMenuContent({
    className,
    sideOffset = 4,
    collisionPadding = 8,
    ref,
    onKeyDown,
    onBlur,
    onCloseAutoFocus,
    onPointerDownOutside,
    onInteractOutside,
    ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Content>) {
    const overlayRef = useOverlayRef(ref);
    const typeahead = useMenuTypeaheadTracker();

    return (
        <DropdownMenuPrimitive.Portal>
            <MenuTypeaheadContext.Provider value={typeahead.value}>
                <DropdownMenuPrimitive.Content
                    ref={overlayRef}
                    data-slot="dropdown-menu-content"
                    sideOffset={sideOffset}
                    collisionPadding={collisionPadding}
                    onCloseAutoFocus={(event) => {
                        onCloseAutoFocus?.(event);
                        // Radix calls this from a timer. Leave focus alone if whatever the
                        // menu opened has taken it by now.
                        const active = document.activeElement;
                        const unclaimed =
                            active === null ||
                            active === document.body ||
                            (event.currentTarget instanceof Node &&
                                event.currentTarget.contains(active));
                        if (!unclaimed) event.preventDefault();
                    }}
                    onKeyDownCapture={typeahead.recordKeyDown}
                    onKeyDown={onKeyDown}
                    onBlur={(event) => {
                        onBlur?.(event);
                        typeahead.handleBlur(event);
                    }}
                    onPointerDownOutside={guardExternalMenuPopoverOutside(onPointerDownOutside)}
                    onInteractOutside={guardExternalMenuPopoverOutside(onInteractOutside)}
                    className={cn(
                        "bg-card text-popover-foreground data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 border-border z-50 max-h-(--radix-dropdown-menu-content-available-height) min-w-[8rem] origin-(--radix-dropdown-menu-content-transform-origin) overflow-x-hidden overflow-y-auto rounded-md border p-1 shadow-md",
                        className,
                    )}
                    {...props}
                />
            </MenuTypeaheadContext.Provider>
        </DropdownMenuPrimitive.Portal>
    );
}

function DropdownMenuGroup({ ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.Group>) {
    return <DropdownMenuPrimitive.Group data-slot="dropdown-menu-group" {...props} />;
}

function DropdownMenuItem({
    className,
    inset,
    variant = "default",
    ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Item> & {
    inset?: boolean;
    variant?: "default" | "destructive";
}) {
    return (
        <DropdownMenuPrimitive.Item
            data-slot="dropdown-menu-item"
            data-inset={inset}
            data-variant={variant}
            className={cn(
                "group focus:bg-accent focus:text-accent-foreground focus:[&_svg:not([class*='text-'])]:text-accent-foreground data-[variant=destructive]:text-destructive data-[variant=destructive]:focus:bg-destructive/10 data-[variant=destructive]:focus:text-destructive dark:data-[variant=destructive]:focus:bg-destructive/20 [&_svg:not([class*='text-'])]:text-muted-foreground data-[variant=destructive]:*:[svg]:text-destructive! relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[inset]:pl-8 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
                className,
            )}
            {...props}
        />
    );
}

function DropdownMenuCheckboxItem({
    className,
    children,
    checked,
    ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.CheckboxItem>) {
    return (
        <DropdownMenuPrimitive.CheckboxItem
            data-slot="dropdown-menu-checkbox-item"
            className={cn(
                "group focus:bg-accent focus:text-accent-foreground relative flex cursor-default items-center gap-2 rounded-sm py-1.5 pr-2 pl-8 text-sm outline-hidden select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
                className,
            )}
            checked={checked}
            {...props}>
            <span className="pointer-events-none absolute left-2 flex size-3.5 items-center justify-center">
                <DropdownMenuPrimitive.ItemIndicator>
                    <PenIcon name="check" className="size-4" />
                </DropdownMenuPrimitive.ItemIndicator>
            </span>
            {children}
        </DropdownMenuPrimitive.CheckboxItem>
    );
}

function DropdownMenuRadioGroup({
    ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioGroup>) {
    return <DropdownMenuPrimitive.RadioGroup data-slot="dropdown-menu-radio-group" {...props} />;
}

function DropdownMenuRadioItem({
    className,
    children,
    ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioItem>) {
    return (
        <DropdownMenuPrimitive.RadioItem
            data-slot="dropdown-menu-radio-item"
            className={cn(
                "group focus:bg-accent focus:text-accent-foreground relative flex cursor-default items-center gap-2 rounded-sm py-1.5 pr-2 pl-8 text-sm outline-hidden select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
                className,
            )}
            {...props}>
            <span className="pointer-events-none absolute left-2 flex size-3.5 items-center justify-center">
                <DropdownMenuPrimitive.ItemIndicator>
                    <PenIcon name="dot" className="size-2" />
                </DropdownMenuPrimitive.ItemIndicator>
            </span>
            {children}
        </DropdownMenuPrimitive.RadioItem>
    );
}

function DropdownMenuLabel({
    className,
    inset,
    ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Label> & {
    inset?: boolean;
}) {
    return (
        <DropdownMenuPrimitive.Label
            data-slot="dropdown-menu-label"
            data-inset={inset}
            className={cn(
                "text-muted-foreground px-2 py-1.5 text-xs font-medium data-inset:pl-8",
                className,
            )}
            {...props}
        />
    );
}

function DropdownMenuSeparator({
    className,
    ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Separator>) {
    return (
        <DropdownMenuPrimitive.Separator
            data-slot="dropdown-menu-separator"
            className={cn("bg-border -mx-1 my-1 h-px", className)}
            {...props}
        />
    );
}

function DropdownMenuShortcut({ className, ...props }: React.ComponentProps<"span">) {
    return (
        <span
            data-slot="dropdown-menu-shortcut"
            className={cn("text-muted-foreground ml-auto text-xs tracking-widest", className)}
            {...props}
        />
    );
}

function DropdownMenuSub({ ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.Sub>) {
    return <DropdownMenuPrimitive.Sub data-slot="dropdown-menu-sub" {...props} />;
}

function DropdownMenuSubTrigger({
    className,
    inset,
    disabled,
    onActivate,
    onClick,
    onKeyDown,
    children,
    ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubTrigger> & {
    inset?: boolean;
    onActivate?: () => void;
}) {
    const closeMenu = useMenuClose();
    const { isTypingAhead } = useMenuTypeahead();
    const handlers = createClickableSubTriggerHandlers({
        disabled,
        onActivate,
        onClick,
        onKeyDown,
        closeMenu,
        isTypingAhead,
    });

    return (
        <DropdownMenuPrimitive.SubTrigger
            data-slot="dropdown-menu-sub-trigger"
            data-inset={inset}
            disabled={disabled}
            className={cn(
                "group focus:bg-accent focus:text-accent-foreground focus:[&_svg:not([class*='text-'])]:text-accent-foreground data-[state=open]:bg-accent/15 data-[state=open]:text-foreground focus:data-[state=open]:bg-accent focus:data-[state=open]:text-accent-foreground [&_svg:not([class*='text-'])]:text-muted-foreground flex items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[inset]:pl-8 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
                onActivate && !disabled ? "cursor-pointer" : "cursor-default",
                className,
            )}
            {...props}
            onClick={handlers.onClick}
            onKeyDown={handlers.onKeyDown}>
            {children}
            {onActivate && !disabled ? (
                <span
                    data-slot="submenu-chevron"
                    aria-label="Open submenu"
                    className="hover:bg-foreground/10 -my-1 -mr-1 ml-auto inline-flex size-6 shrink-0 items-center justify-center rounded-sm">
                    <PenIcon name="chevron" className="size-4" />
                </span>
            ) : (
                <PenIcon name="chevron" className="ml-auto size-4" />
            )}
        </DropdownMenuPrimitive.SubTrigger>
    );
}

function DropdownMenuSubContent({
    className,
    collisionPadding = 8,
    interactive = false,
    ref,
    onFocus,
    onFocusOutside,
    onPointerDownOutside,
    onInteractOutside,
    onKeyDown,
    onBlur,
    children,
    ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubContent> & {
    interactive?: boolean;
}) {
    const overlayRef = useOverlayRef(ref);
    const setPanelEl = useInteractivePanelFocusGuard(interactive);
    const composedRef = React.useCallback(
        (el: HTMLDivElement | null) => {
            setPanelEl(el);
            return overlayRef(el);
        },
        [overlayRef, setPanelEl],
    );
    const typeahead = useMenuTypeaheadTracker();
    const interactiveHandlers = createInteractiveSubContentHandlers({
        interactive,
        onFocus,
        onFocusOutside,
        onPointerDownOutside,
        onInteractOutside,
    });

    return (
        <DropdownMenuPrimitive.Portal>
            <MenuTypeaheadContext.Provider value={typeahead.value}>
                <DropdownMenuPrimitive.SubContent
                    ref={composedRef}
                    data-slot="dropdown-menu-sub-content"
                    collisionPadding={collisionPadding}
                    onFocus={interactiveHandlers.onFocus}
                    onFocusOutside={interactiveHandlers.onFocusOutside}
                    onPointerDownOutside={interactiveHandlers.onPointerDownOutside}
                    onInteractOutside={interactiveHandlers.onInteractOutside}
                    onKeyDownCapture={interactive ? undefined : typeahead.recordKeyDown}
                    onKeyDown={onKeyDown}
                    onBlur={(event) => {
                        onBlur?.(event);
                        if (!interactive) typeahead.handleBlur(event);
                    }}
                    className={cn(
                        "bg-card text-popover-foreground data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 border-border z-50 max-h-[var(--radix-dropdown-menu-content-available-height,calc(100svh-1rem))] min-w-[8rem] origin-(--radix-dropdown-menu-content-transform-origin) overflow-x-hidden overflow-y-auto rounded-md border p-1 shadow-lg",
                        className,
                    )}
                    {...props}>
                    {interactive ? (
                        <div className="contents" onKeyDown={handleInteractivePanelKeyDown}>
                            {children}
                        </div>
                    ) : (
                        children
                    )}
                </DropdownMenuPrimitive.SubContent>
            </MenuTypeaheadContext.Provider>
        </DropdownMenuPrimitive.Portal>
    );
}

export {
    DropdownMenu,
    DropdownMenuTrigger,
    DropdownMenuContent,
    DropdownMenuGroup,
    DropdownMenuLabel,
    DropdownMenuItem,
    DropdownMenuCheckboxItem,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
    DropdownMenuShortcut,
    DropdownMenuSub,
    DropdownMenuSubTrigger,
    DropdownMenuSubContent,
};
