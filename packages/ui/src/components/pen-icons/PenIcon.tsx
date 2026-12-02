import { useId, useMemo } from "react";
import { PEN_ICON_SOURCES } from "./sources.generated";
import type { PenIconProps } from "./types";

export function PenIcon({ name, turn, className, "aria-label": label }: PenIconProps) {
    const uid = `pen-${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;
    // React 19 compares this prop by identity: a fresh object would rewrite innerHTML on every render.
    const markup = useMemo(
        () => ({ __html: PEN_ICON_SOURCES[name].replaceAll("__PEN__", uid) }),
        [name, uid],
    );
    const transform =
        turn === "down"
            ? "rotate(90deg)"
            : turn === "up"
              ? "rotate(-90deg)"
              : turn === "left"
                ? "rotate(180deg)"
                : undefined;
    return (
        <svg
            viewBox="0 0 24 24"
            fill="none"
            className={className}
            aria-label={label}
            aria-hidden={label === undefined ? true : undefined}
            role={label === undefined ? undefined : "img"}
            style={transform ? { transform } : undefined}
            dangerouslySetInnerHTML={markup}
        />
    );
}
