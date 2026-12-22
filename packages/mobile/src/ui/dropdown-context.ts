import { createContext, useContext, type ComponentRef } from "react";
import type { View } from "react-native";

import type { MobilePenIconName } from "./pen-icons.generated";

export type DropdownViewRef = ComponentRef<typeof View>;

type DropdownOptionTone = "default" | "warning" | "destructive";

export interface DropdownOption<T extends string = string> {
    readonly value: T;
    readonly label: string;
    /** Optional muted mono metadata rendered on the right (e.g. `"(main)"` or `"SDK"`). */
    readonly meta?: string;
    /** Optional compact code-well badge rendered ahead of the label (e.g. `"TF"`, `"FLR"`). */
    readonly codeWell?: string;
    /** Optional Pen icon rendered ahead of the label when `codeWell` is omitted. */
    readonly icon?: MobilePenIconName;
    /** Optional tint for `icon`. */
    readonly iconColor?: string;
    /** Optional semantic colour for the option label and default icon. */
    readonly tone?: DropdownOptionTone;
    /** Render a subtle horizontal divider directly above this option. */
    readonly dividerBefore?: boolean;
    readonly disabled?: boolean;
}

export interface OpenDropdownRequest {
    readonly id: string;
    readonly anchorRef: { readonly current: DropdownViewRef | null };
    readonly focusRef: { readonly current: DropdownViewRef | null };
    readonly value: string | null;
    readonly options: readonly DropdownOption[];
    readonly onSelect: (value: string) => void;
    readonly maxHeight?: number;
    readonly minWidth?: number;
    readonly maxWidth?: number;
    readonly align?: "start" | "end";
    /** `"select"` shows the selected checkmark column and restores trigger focus; `"action"` omits it. */
    readonly mode?: "select" | "action";
}

export interface DropdownHostContextValue {
    readonly openId: string | null;
    readonly toggle: (request: OpenDropdownRequest) => void;
    readonly refresh: (request: OpenDropdownRequest) => void;
    readonly dismissIfOwned: (id: string) => void;
}

export const DropdownHostContext = createContext<DropdownHostContextValue | null>(null);

export function useDropdownHost(): DropdownHostContextValue {
    const host = useContext(DropdownHostContext);
    if (!host) {
        throw new Error("Dropdown must be rendered inside a DropdownHost");
    }
    return host;
}
