import { useDismissableOverlayRef } from "@/lib/drag-area-cover";
import { useOverlayRef } from "@/lib/overlay-registry";
import * as React from "react";
import { createPortal } from "react-dom";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { DropdownMenu as DropdownMenuPrimitive, Slot } from "radix-ui";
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
import {
    floatingMotion,
    floatingSurface,
    menuItem,
    menuLabel,
    menuSeparator,
    menuSubTrigger,
    submenuMotion,
} from "./overlay-styles";

// Only one context menu is open at a time across triggers so right-clicking
// a second row immediately dismisses the first and opens the new one.
let activeContextMenuCloser: (() => void) | null = null;

interface ContextMenuState {
    open: boolean;
    /** Counts how often the menu was opened, to tell a late callback from the current one. */
    opening: number;
    openAt: (x: number, y: number, invoker: HTMLElement | null) => void;
    markOutsideInteraction: () => void;
    registerContentEl: (el: HTMLDivElement | null) => void;
    getRestoreTarget: (opening: number) => HTMLElement | null;
}

const ContextMenuStateContext = React.createContext<ContextMenuState>({
    open: false,
    opening: 0,
    openAt: () => {},
    markOutsideInteraction: () => {},
    registerContentEl: () => {},
    getRestoreTarget: () => null,
});

interface ContextMenuProps {
    children?: React.ReactNode;
    onOpenChange?: (open: boolean) => void;
    dir?: "ltr" | "rtl";
}

function ContextMenu({ children, onOpenChange, dir }: ContextMenuProps) {
    ensureModalityListeners();
    const [open, setOpen] = React.useState(false);
    const [anchorMounted, setAnchorMounted] = React.useState(false);
    const [point, setPoint] = React.useState({ x: 0, y: 0 });
    const [opening, setOpening] = React.useState(0);
    const openingRef = React.useRef(0);
    const unmountTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const invokerRef = React.useRef<HTMLElement | null>(null);
    const contentElRef = React.useRef<HTMLDivElement | null>(null);
    const interactedOutsideRef = React.useRef(false);
    const closerRef = React.useRef<() => void>(() => {});

    const handleOpenChange = React.useCallback(
        (next: boolean) => {
            if (next) {
                if (unmountTimerRef.current) {
                    clearTimeout(unmountTimerRef.current);
                    unmountTimerRef.current = null;
                }
                setAnchorMounted(true);
            } else {
                if (activeContextMenuCloser === closerRef.current) {
                    activeContextMenuCloser = null;
                }
                if (unmountTimerRef.current) clearTimeout(unmountTimerRef.current);
                // Keep the virtual anchor mounted briefly so Radix's close animation finishes cleanly.
                unmountTimerRef.current = setTimeout(() => {
                    unmountTimerRef.current = null;
                    setAnchorMounted(false);
                }, 300);
            }
            setOpen(next);
            onOpenChange?.(next);
        },
        [onOpenChange],
    );

    const closeMenu = React.useCallback(() => {
        handleOpenChange(false);
    }, [handleOpenChange]);

    const closeFromHandoff = React.useCallback(() => {
        interactedOutsideRef.current = true;
        handleOpenChange(false);
    }, [handleOpenChange]);

    React.useEffect(() => {
        closerRef.current = closeFromHandoff;
    }, [closeFromHandoff]);

    React.useEffect(
        () => () => {
            if (unmountTimerRef.current) {
                clearTimeout(unmountTimerRef.current);
                unmountTimerRef.current = null;
            }
            if (activeContextMenuCloser === closerRef.current) {
                activeContextMenuCloser = null;
            }
        },
        [],
    );

    const openAt = React.useCallback(
        (x: number, y: number, invoker: HTMLElement | null) => {
            if (activeContextMenuCloser && activeContextMenuCloser !== closerRef.current) {
                activeContextMenuCloser();
            }
            activeContextMenuCloser = closerRef.current;
            invokerRef.current = invoker;
            interactedOutsideRef.current = false;
            openingRef.current += 1;
            setOpening(openingRef.current);
            setPoint({ x, y });
            handleOpenChange(true);
        },
        [handleOpenChange],
    );

    const markOutsideInteraction = React.useCallback(() => {
        interactedOutsideRef.current = true;
    }, []);

    const registerContentEl = React.useCallback((el: HTMLDivElement | null) => {
        contentElRef.current = el;
    }, []);

    const getRestoreTarget = React.useCallback((forOpening: number): HTMLElement | null => {
        // Radix calls back from a timer, so the menu may have been opened again since. The
        // refs below are the new opening's then.
        if (forOpening !== openingRef.current) return null;
        const outside = interactedOutsideRef.current;
        interactedOutsideRef.current = false;
        if (outside) return null;
        const active = document.activeElement;
        const focusUnclaimed =
            active === null ||
            active === document.body ||
            Boolean(contentElRef.current?.contains(active));
        if (!focusUnclaimed) return null;
        const target = invokerRef.current;
        return target?.isConnected ? target : null;
    }, []);

    const stateValue = React.useMemo<ContextMenuState>(
        () => ({
            open,
            opening,
            openAt,
            markOutsideInteraction,
            registerContentEl,
            getRestoreTarget,
        }),
        [open, opening, openAt, markOutsideInteraction, registerContentEl, getRestoreTarget],
    );

    const virtualAnchor = (
        <DropdownMenuPrimitive.Trigger asChild>
            <span
                aria-hidden="true"
                tabIndex={-1}
                style={{
                    position: "fixed",
                    left: point.x,
                    top: point.y,
                    width: 0,
                    height: 0,
                    pointerEvents: "none",
                }}
            />
        </DropdownMenuPrimitive.Trigger>
    );

    return (
        <MenuCloseContext.Provider value={closeMenu}>
            <ContextMenuStateContext.Provider value={stateValue}>
                <DropdownMenuPrimitive.Root
                    data-slot="context-menu"
                    open={open}
                    onOpenChange={handleOpenChange}
                    dir={dir}
                    modal={false}>
                    {anchorMounted &&
                        (typeof document !== "undefined"
                            ? createPortal(virtualAnchor, document.body)
                            : virtualAnchor)}
                    {children}
                </DropdownMenuPrimitive.Root>
            </ContextMenuStateContext.Provider>
        </MenuCloseContext.Provider>
    );
}

function ContextMenuTrigger({
    asChild = false,
    disabled = false,
    onContextMenu,
    ...props
}: React.ComponentProps<"span"> & {
    asChild?: boolean;
    disabled?: boolean;
}) {
    const { open, openAt } = React.useContext(ContextMenuStateContext);
    const Comp = asChild ? Slot.Root : "span";

    return (
        <Comp
            data-slot="context-menu-trigger"
            data-context-menu-state={open ? "open" : "closed"}
            data-disabled={disabled ? "" : undefined}
            {...props}
            onContextMenu={(event: React.MouseEvent<HTMLSpanElement>) => {
                onContextMenu?.(event);
                if (disabled || event.defaultPrevented) return;
                event.preventDefault();
                const invoker =
                    document.activeElement instanceof HTMLElement &&
                    event.currentTarget.contains(document.activeElement)
                        ? document.activeElement
                        : event.currentTarget instanceof HTMLElement
                          ? event.currentTarget
                          : null;
                openAt(event.clientX, event.clientY, invoker);
            }}
        />
    );
}

function ContextMenuContent({
    className,
    collisionPadding = 8,
    ref,
    onKeyDown,
    onBlur,
    onCloseAutoFocus,
    onPointerDownOutside,
    onInteractOutside,
    ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Content>) {
    const overlayRef = useDismissableOverlayRef(ref);
    const typeahead = useMenuTypeaheadTracker();
    const { opening, markOutsideInteraction, registerContentEl, getRestoreTarget } =
        React.useContext(ContextMenuStateContext);
    const composedRef = React.useCallback(
        (el: HTMLDivElement | null) => {
            registerContentEl(el);
            return overlayRef(el);
        },
        [overlayRef, registerContentEl],
    );
    const guardedPointerDownOutside = guardExternalMenuPopoverOutside(onPointerDownOutside);
    const guardedInteractOutside = guardExternalMenuPopoverOutside(onInteractOutside);

    return (
        <DropdownMenuPrimitive.Portal>
            <MenuTypeaheadContext.Provider value={typeahead.value}>
                <DropdownMenuPrimitive.Content
                    ref={composedRef}
                    data-slot="context-menu-content"
                    side="bottom"
                    align="start"
                    sideOffset={0}
                    collisionPadding={collisionPadding}
                    onCloseAutoFocus={(event) => {
                        onCloseAutoFocus?.(event);
                        // Never focus the hidden zero-size virtual pointer anchor.
                        event.preventDefault();
                        const restoreTarget = getRestoreTarget(opening);
                        if (restoreTarget) {
                            restoreTarget.focus();
                        }
                    }}
                    onKeyDownCapture={typeahead.recordKeyDown}
                    onKeyDown={onKeyDown}
                    onBlur={(event) => {
                        onBlur?.(event);
                        typeahead.handleBlur(event);
                    }}
                    onPointerDownOutside={(event) => {
                        guardedPointerDownOutside(event);
                        if (!event.defaultPrevented) markOutsideInteraction();
                    }}
                    onInteractOutside={(event) => {
                        guardedInteractOutside(event);
                        if (!event.defaultPrevented) markOutsideInteraction();
                    }}
                    className={cn(
                        floatingSurface,
                        floatingMotion,
                        "max-h-(--radix-dropdown-menu-content-available-height) min-w-[8rem] overflow-x-hidden overflow-y-auto p-1",
                        className,
                    )}
                    {...props}
                />
            </MenuTypeaheadContext.Provider>
        </DropdownMenuPrimitive.Portal>
    );
}

function ContextMenuItem({
    className,
    variant = "default",
    ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Item> & {
    variant?: "default" | "destructive";
}) {
    return (
        <DropdownMenuPrimitive.Item
            data-slot="context-menu-item"
            data-variant={variant}
            className={cn(menuItem, className)}
            {...props}
        />
    );
}

function ContextMenuSeparator({
    className,
    ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Separator>) {
    return (
        <DropdownMenuPrimitive.Separator
            data-slot="context-menu-separator"
            className={cn(menuSeparator, className)}
            {...props}
        />
    );
}

function ContextMenuLabel({
    className,
    inset,
    ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Label> & {
    inset?: boolean;
}) {
    return (
        <DropdownMenuPrimitive.Label
            data-slot="context-menu-label"
            data-inset={inset}
            className={cn(menuLabel, className)}
            {...props}
        />
    );
}

function ContextMenuSub({ ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.Sub>) {
    return <DropdownMenuPrimitive.Sub data-slot="context-menu-sub" {...props} />;
}

function ContextMenuSubTrigger({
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
            data-slot="context-menu-sub-trigger"
            data-inset={inset}
            disabled={disabled}
            className={cn(
                menuSubTrigger,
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
                    <PenIcon name="chevron" />
                </span>
            ) : (
                <PenIcon name="chevron" className="ml-auto" />
            )}
        </DropdownMenuPrimitive.SubTrigger>
    );
}

function ContextMenuSubContent({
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
                    data-slot="context-menu-sub-content"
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
                        floatingSurface,
                        submenuMotion,
                        "max-h-[var(--radix-dropdown-menu-content-available-height,calc(100svh-1rem))] min-w-[8rem] overflow-x-hidden overflow-y-auto p-1",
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
    ContextMenu,
    ContextMenuTrigger,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuLabel,
    ContextMenuSub,
    ContextMenuSubTrigger,
    ContextMenuSubContent,
};
