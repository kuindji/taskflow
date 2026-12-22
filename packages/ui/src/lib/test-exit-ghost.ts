/** What a fading copy's computed animation reports. happy-dom loads no stylesheet. */
export const ghostAnimation = { name: "exit-ghost", duration: "0.09s" };

/** Makes the copies `exit-ghost.ts` leaves look animated. Returns the function that undoes it. */
export function stubGhostAnimation(): () => void {
    const real = globalThis.getComputedStyle;
    Object.assign(ghostAnimation, { name: "exit-ghost", duration: "0.09s" });
    globalThis.getComputedStyle = (el, pseudo) => {
        const style = real(el, pseudo);
        if (!el.hasAttribute("data-exit-ghost")) return style;
        return new Proxy(style, {
            get(target, key): unknown {
                if (key === "animationName") return ghostAnimation.name;
                if (key === "animationDuration") return ghostAnimation.duration;
                const value: unknown = Reflect.get(target, key, target);
                return typeof value === "function" ? value.bind(target) : value;
            },
        });
    };
    return () => {
        globalThis.getComputedStyle = real;
    };
}
