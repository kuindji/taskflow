import * as React from "react";

const EXTERNAL_MENU_POPOVER_SELECTOR =
    '[data-slot="select-content"], [data-slot="popover-content"], [data-slot="tooltip-content"]';

const OPEN_NESTED_OVERLAY_SELECTOR =
    '[data-slot="select-content"][data-state="open"], [data-slot="popover-content"][data-state="open"]';

const FOCUSABLE_CONTROLS_SELECTOR =
    'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"]):not([disabled])';

const TYPEAHEAD_RESET_KEYS = new Set([
    "Escape",
    "Enter",
    "Tab",
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "Home",
    "End",
]);

// Mirrors Radix Menu's keyboard-vs-pointer modality tracking so interactive
// submenus autofocus their first control on keyboard open without stealing
// focus during pointer hover.
let keyboardModality = false;
let modalityListenersMounted = false;

function ensureModalityListeners(): void {
    if (modalityListenersMounted || typeof document === "undefined") return;
    modalityListenersMounted = true;
    const onKeyDown = () => {
        keyboardModality = true;
    };
    const onPointer = () => {
        keyboardModality = false;
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("pointermove", onPointer, true);
}

function isKeyboardModality(): boolean {
    ensureModalityListeners();
    return keyboardModality;
}

const MenuCloseContext = React.createContext<() => void>(() => {});

function useMenuClose(): () => void {
    return React.useContext(MenuCloseContext);
}

interface MenuTypeaheadContextValue {
    isTypingAhead: () => boolean;
}

const MenuTypeaheadContext = React.createContext<MenuTypeaheadContextValue>({
    isTypingAhead: () => false,
});

function useMenuTypeahead(): MenuTypeaheadContextValue {
    return React.useContext(MenuTypeaheadContext);
}

function useMenuTypeaheadTracker() {
    const activeRef = React.useRef(false);
    const timerRef = React.useRef<number | null>(null);

    const clear = React.useCallback(() => {
        activeRef.current = false;
        if (timerRef.current !== null) {
            window.clearTimeout(timerRef.current);
            timerRef.current = null;
        }
    }, []);

    React.useEffect(() => clear, [clear]);

    const recordKeyDown = React.useCallback(
        (event: React.KeyboardEvent) => {
            if (TYPEAHEAD_RESET_KEYS.has(event.key)) {
                clear();
                return;
            }
            if (event.ctrlKey || event.altKey || event.metaKey || event.key.length !== 1) {
                return;
            }
            if (event.key !== " " || activeRef.current) {
                activeRef.current = true;
                if (timerRef.current !== null) window.clearTimeout(timerRef.current);
                timerRef.current = window.setTimeout(() => {
                    activeRef.current = false;
                    timerRef.current = null;
                }, 1000);
            }
        },
        [clear],
    );

    const handleBlur = React.useCallback(
        (event: React.FocusEvent<HTMLElement>) => {
            const container = event.currentTarget;
            if (event.relatedTarget && container.contains(event.relatedTarget)) {
                return;
            }
            // Defer when relatedTarget is null so intra-menu focus moves
            // (including Radix's setTimeout typeahead focus) do not clear the buffer.
            queueMicrotask(() => {
                if (!container.isConnected || !container.contains(document.activeElement)) {
                    clear();
                }
            });
        },
        [clear],
    );

    const value = React.useMemo<MenuTypeaheadContextValue>(
        () => ({ isTypingAhead: () => activeRef.current }),
        [],
    );

    return { value, recordKeyDown, handleBlur };
}

function isMenuExternalPopoverTarget(target: EventTarget | null): boolean {
    return target instanceof Element && target.closest(EXTERNAL_MENU_POPOVER_SELECTOR) !== null;
}

function hasOpenNestedOverlay(): boolean {
    return (
        typeof document !== "undefined" &&
        document.querySelector(OPEN_NESTED_OVERLAY_SELECTOR) !== null
    );
}

function getFocusableControls(container: HTMLElement): HTMLElement[] {
    const nodes = container.querySelectorAll(FOCUSABLE_CONTROLS_SELECTOR);
    const result: HTMLElement[] = [];
    for (const node of nodes) {
        if (
            node instanceof HTMLElement &&
            !node.hidden &&
            node.getAttribute("aria-hidden") !== "true" &&
            !node.closest('[aria-hidden="true"], [hidden]')
        ) {
            result.push(node);
        }
    }
    return result;
}

function isTextEditableTarget(target: EventTarget | null): boolean {
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return true;
    return target instanceof HTMLElement && target.isContentEditable;
}

function isSubmenuChevronTarget(target: EventTarget | null): boolean {
    return target instanceof Element && target.closest('[data-slot="submenu-chevron"]') !== null;
}

interface ClickableSubTriggerHandlerParams {
    disabled?: boolean;
    onActivate?: () => void;
    onClick?: React.MouseEventHandler<HTMLDivElement>;
    onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>;
    closeMenu: () => void;
    isTypingAhead: () => boolean;
}

function createClickableSubTriggerHandlers({
    disabled,
    onActivate,
    onClick,
    onKeyDown,
    closeMenu,
    isTypingAhead,
}: ClickableSubTriggerHandlerParams): {
    onClick?: React.MouseEventHandler<HTMLDivElement>;
    onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>;
} {
    if (!onActivate) {
        return { onClick, onKeyDown };
    }

    return {
        onClick: (event) => {
            onClick?.(event);
            if (disabled || event.defaultPrevented) return;
            // Tapping the chevron opens the submenu instead of running the default
            // action, giving touch users a dedicated way to reach model/options submenus.
            if (isSubmenuChevronTarget(event.target)) return;
            event.preventDefault();
            onActivate();
            closeMenu();
        },
        onKeyDown: (event) => {
            onKeyDown?.(event);
            if (disabled || event.defaultPrevented) return;
            if (event.key === "Enter" || (event.key === " " && !isTypingAhead())) {
                event.preventDefault();
                onActivate();
                closeMenu();
            }
        },
    };
}

interface InteractiveSubContentHandlerParams {
    interactive?: boolean;
    onFocus?: React.FocusEventHandler<HTMLDivElement>;
    onFocusOutside?: (event: CustomEvent<{ originalEvent: FocusEvent }>) => void;
    onPointerDownOutside?: (event: CustomEvent<{ originalEvent: PointerEvent }>) => void;
    onInteractOutside?: (event: CustomEvent<{ originalEvent: PointerEvent | FocusEvent }>) => void;
}

function createInteractiveSubContentHandlers({
    interactive,
    onFocus,
    onFocusOutside,
    onPointerDownOutside,
    onInteractOutside,
}: InteractiveSubContentHandlerParams) {
    if (!interactive) {
        return {
            onFocus,
            onFocusOutside,
            onPointerDownOutside,
            onInteractOutside,
        };
    }

    return {
        // Radix MenuSubContent hardcodes onOpenAutoFocus to focus the container itself
        // on keyboard open. Redirect focus into the first enabled form control.
        onFocus: (event: React.FocusEvent<HTMLDivElement>) => {
            onFocus?.(event);
            if (event.target !== event.currentTarget) return;
            if (!isKeyboardModality()) return;
            const first = getFocusableControls(event.currentTarget)[0];
            if (first) {
                first.focus();
            }
        },
        onFocusOutside: (event: CustomEvent<{ originalEvent: FocusEvent }>) => {
            if (isMenuExternalPopoverTarget(event.target) || hasOpenNestedOverlay()) {
                event.preventDefault();
                return;
            }
            onFocusOutside?.(event);
        },
        onPointerDownOutside: (event: CustomEvent<{ originalEvent: PointerEvent }>) => {
            if (isMenuExternalPopoverTarget(event.target)) {
                event.preventDefault();
                return;
            }
            onPointerDownOutside?.(event);
        },
        onInteractOutside: (event: CustomEvent<{ originalEvent: PointerEvent | FocusEvent }>) => {
            if (isMenuExternalPopoverTarget(event.target)) {
                event.preventDefault();
                return;
            }
            onInteractOutside?.(event);
        },
    };
}

/**
 * Watches an interactive submenu panel for removed controls (e.g. CodexModelSelect
 * swapping its Popover button for a fallback text input when discovery fails) and
 * keeps focus inside the panel instead of letting it drop to document.body.
 */
function useInteractivePanelFocusGuard(interactive: boolean) {
    const [element, setElement] = React.useState<HTMLDivElement | null>(null);
    const hadFocusInsideRef = React.useRef(false);

    React.useEffect(() => {
        if (!interactive || !element) return;

        hadFocusInsideRef.current = element.contains(document.activeElement);

        const onFocusIn = () => {
            hadFocusInsideRef.current = element.contains(document.activeElement);
        };
        const onFocusOut = (event: FocusEvent) => {
            const next = event.relatedTarget;
            if (next instanceof Node && !element.contains(next)) {
                hadFocusInsideRef.current = false;
            }
        };

        element.addEventListener("focusin", onFocusIn);
        element.addEventListener("focusout", onFocusOut);

        const observer = new MutationObserver((mutations) => {
            if (!hadFocusInsideRef.current || hasOpenNestedOverlay()) return;
            if (document.activeElement !== document.body && document.activeElement !== null) return;
            if (!mutations.some((m) => m.removedNodes.length > 0)) return;
            const first = getFocusableControls(element)[0];
            if (first) {
                first.focus();
            } else {
                element.focus({ preventScroll: true });
            }
        });
        observer.observe(element, { childList: true, subtree: true });

        return () => {
            element.removeEventListener("focusin", onFocusIn);
            element.removeEventListener("focusout", onFocusOut);
            observer.disconnect();
            hadFocusInsideRef.current = false;
        };
    }, [interactive, element]);

    return setElement;
}

/**
 * Handles keydowns on an inner wrapper inside an interactive MenuSubContent so
 * form-control keys (and React-bubbled events from portaled Select/Popover pickers)
 * are stopped BEFORE reaching Radix MenuSubContent's own onKeyDown handler.
 */
function handleInteractivePanelKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (isMenuExternalPopoverTarget(event.target) || hasOpenNestedOverlay()) {
        event.stopPropagation();
        return;
    }

    if (event.key === "Escape") {
        return;
    }

    if (event.key === "Tab") {
        const controls = getFocusableControls(event.currentTarget);
        if (controls.length === 0) return;
        event.preventDefault();
        event.stopPropagation();
        const currentIndex = controls.indexOf(document.activeElement as HTMLElement);
        const nextIndex = event.shiftKey
            ? currentIndex <= 0
                ? controls.length - 1
                : currentIndex - 1
            : currentIndex < 0 || currentIndex >= controls.length - 1
              ? 0
              : currentIndex + 1;
        controls[nextIndex]?.focus();
        return;
    }

    if (event.key === "ArrowLeft") {
        // Keep ArrowLeft inside text inputs (e.g. Pi Tools field), but allow
        // ArrowLeft on buttons / closed combobox triggers to exit back to SubTrigger.
        if (isTextEditableTarget(event.target)) {
            event.stopPropagation();
        }
        return;
    }

    event.stopPropagation();
}

function guardExternalMenuPopoverOutside<
    T extends CustomEvent<{ originalEvent: PointerEvent | FocusEvent }>,
>(handler?: (event: T) => void) {
    return (event: T) => {
        if (isMenuExternalPopoverTarget(event.target)) {
            event.preventDefault();
            return;
        }
        handler?.(event);
    };
}

export {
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
};
