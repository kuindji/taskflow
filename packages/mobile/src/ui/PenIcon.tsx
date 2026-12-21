import type { ReactElement } from "react";
import { View, type ColorValue, type ViewStyle } from "react-native";
import { parse, SvgAst, type JsxAST } from "react-native-svg";

import { MOBILE_PEN_ICON_SOURCES, type MobilePenIconName } from "./pen-icons.generated";

/**
 * Pen chevrons and arrows point right by default. Mirroring keeps hatching on the
 * drawn side when pointing left; down and up are quarter turns.
 */
export type PenIconTurn = "mirror" | "down" | "up";

const TURNS: Record<PenIconTurn, NonNullable<ViewStyle["transform"]>> = {
    mirror: [{ scaleX: -1 }],
    down: [{ rotate: "90deg" }],
    up: [{ rotate: "-90deg" }],
};

const astCache = new Map<MobilePenIconName, JsxAST | null>();

/** Parses each generated Pen SVG once, on first use. */
function penIconAst(name: MobilePenIconName): JsxAST | null {
    let ast = astCache.get(name);
    if (ast === undefined) {
        ast = parse(MOBILE_PEN_ICON_SOURCES[name]);
        astCache.set(name, ast);
    }
    return ast;
}

export interface PenIconProps {
    name: MobilePenIconName;
    color: ColorValue;
    size: number;
    turn?: PenIconTurn;
}

/** One hand-drawn BearingKind Pen icon tinted with `color`. */
export function PenIcon({ name, color, size, turn }: PenIconProps): ReactElement {
    // Omit `transform` when `turn` is undefined: RN 0.88's processTransform crashes
    // if an explicit `transform: undefined` reaches native layout after a turned render.
    const style: ViewStyle =
        turn === undefined
            ? { width: size, height: size }
            : { width: size, height: size, transform: TURNS[turn] };
    return (
        <View
            accessible={false}
            importantForAccessibility="no-hide-descendants"
            pointerEvents="none"
            style={style}>
            <SvgAst ast={penIconAst(name)} override={{ color, width: size, height: size }} />
        </View>
    );
}
