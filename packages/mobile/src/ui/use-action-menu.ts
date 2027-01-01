import { useCallback, useEffect, useId, useMemo, useRef } from "react";

import {
    useDropdownHost,
    type DropdownOption,
    type DropdownViewRef,
    type OpenDropdownRequest,
} from "./dropdown-context";

const DEFAULT_MENU_MIN_WIDTH = 216;
const DEFAULT_MENU_MAX_WIDTH = 264;

export interface ActionMenuSettings<T extends string = string> {
    /** Memoize them: new options re-place an open menu. Without any, the menu doesn't open. */
    options: readonly DropdownOption<T>[];
    onSelect: (value: T) => void;
    disabled?: boolean;
    minWidth?: number;
    maxWidth?: number;
    align?: "start" | "end";
    /** Incrementing or changing this key dismisses the menu if open (e.g. on route blur). */
    dismissKey?: string | number;
}

/**
 * An action popover in the nearest `DropdownHost`, placed at `anchorRef`, with the focus going back
 * to `focusRef`. An element that is both takes `ref`.
 */
export function useActionMenu<T extends string = string>({
    options,
    onSelect,
    disabled = false,
    minWidth = DEFAULT_MENU_MIN_WIDTH,
    maxWidth = DEFAULT_MENU_MAX_WIDTH,
    align = "end",
    dismissKey,
}: ActionMenuSettings<T>) {
    const { openId, toggle: toggleRequest, refresh, dismissIfOwned } = useDropdownHost();
    const id = useId();
    const anchorRef = useRef<DropdownViewRef | null>(null);
    const focusRef = useRef<DropdownViewRef | null>(null);
    const onSelectRef = useRef(onSelect);
    const unavailable = disabled || options.length === 0;

    useEffect(() => {
        onSelectRef.current = onSelect;
    }, [onSelect]);

    const stableOnSelect = useCallback((next: string) => {
        onSelectRef.current(next as T);
    }, []);

    const request = useMemo<OpenDropdownRequest>(
        () => ({
            id,
            anchorRef,
            focusRef,
            value: null,
            options,
            onSelect: stableOnSelect,
            minWidth,
            maxWidth,
            align,
            mode: "action",
        }),
        [id, options, stableOnSelect, minWidth, maxWidth, align],
    );

    useEffect(() => {
        refresh(request);
    }, [refresh, request]);

    useEffect(() => {
        if (unavailable) {
            dismissIfOwned(id);
        }
    }, [unavailable, dismissIfOwned, id]);

    useEffect(() => {
        if (dismissKey !== undefined) {
            dismissIfOwned(id);
        }
    }, [dismissKey, dismissIfOwned, id]);

    useEffect(() => {
        return () => {
            dismissIfOwned(id);
        };
    }, [dismissIfOwned, id]);

    const ref = useCallback((view: DropdownViewRef | null) => {
        anchorRef.current = view;
        focusRef.current = view;
    }, []);

    const toggle = () => {
        if (!unavailable) toggleRequest(request);
    };

    return { anchorRef, focusRef, ref, isOpen: openId === id, unavailable, toggle };
}
