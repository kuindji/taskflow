import { type CSSProperties, useId, useMemo } from "react";
import { PLUGIN_COMPONENTS } from "./plugin-components";
import { PEN_ICON_SOURCES } from "./sources.generated";
import type { PenIconName, PenIconProps, PenTurn } from "./types";

type SyncedName = keyof typeof PEN_ICON_SOURCES;
type RootProps = {
    className?: string;
    style?: CSSProperties;
    "aria-label"?: string;
    "aria-hidden"?: true;
    role?: "img";
};

const isPluginIcon = (name: PenIconName): name is keyof typeof PLUGIN_COMPONENTS =>
    Object.hasOwn(PLUGIN_COMPONENTS, name);

function rotation(turn: PenTurn | undefined): CSSProperties | undefined {
    const transform =
        turn === "down"
            ? "rotate(90deg)"
            : turn === "up"
              ? "rotate(-90deg)"
              : turn === "left"
                ? "rotate(180deg)"
                : undefined;
    return transform ? { transform } : undefined;
}

export function PenIcon({ name, turn, className, "aria-label": label }: PenIconProps) {
    // aria-hidden and role are always passed, so a plugin component's own defaults (keyed on `title`) never apply
    const root: RootProps = {
        className,
        style: rotation(turn),
        "aria-label": label,
        "aria-hidden": label === undefined ? true : undefined,
        role: label === undefined ? undefined : "img",
    };
    if (isPluginIcon(name)) {
        const Icon = PLUGIN_COMPONENTS[name];
        return <Icon {...root} />;
    }
    return <SyncedPenIcon name={name} root={root} />;
}

function SyncedPenIcon({ name, root }: { name: SyncedName; root: RootProps }) {
    const uid = `pen-${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;
    // React 19 compares this prop by identity: a fresh object would rewrite innerHTML on every render.
    const markup = useMemo(
        () => ({ __html: PEN_ICON_SOURCES[name].replaceAll("__PEN__", uid) }),
        [name, uid],
    );
    return <svg viewBox="0 0 24 24" fill="none" {...root} dangerouslySetInnerHTML={markup} />;
}
