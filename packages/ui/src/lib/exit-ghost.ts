/**
 * Closed overlays unmount at once, so focus, keys and clicks behave as if there were no
 * animation. What fades out is a lifeless copy left in the same place (see `global.css`).
 */

export interface ExitSnapshot {
    rect: DOMRect;
    /**
     * Where the copy goes: above what the overlay covered, below what opens in its place. An
     * overlay rendered inside another one has a place in there too. That one comes first, and
     * is used as long as the outer overlay stays.
     */
    markers: Comment[];
    /** The copy, not in the document yet. */
    ghost: HTMLElement;
    /** The parts of the copy to scroll once it is in the document. */
    scrolled: { node: Element; top: number; left: number }[];
}

/** How long to wait past the animation: a hidden window may never fire its events. */
const REMOVAL_GRACE_MS = 100;

const ID_LIST_ATTRIBUTES = new Set([
    "for",
    "form",
    "list",
    "aria-activedescendant",
    "aria-controls",
    "aria-describedby",
    "aria-details",
    "aria-errormessage",
    "aria-flowto",
    "aria-labelledby",
    "aria-owns",
]);

let ghostCount = 0;

/** The overlay each marker stands for. */
const markedOverlays = new WeakMap<Node, HTMLElement>();

function withDescendants(root: Element): Element[] {
    return [root, ...root.querySelectorAll("*")];
}

/** Radix positions menus and popovers through a wrapper that goes away with them. */
function positioned(el: HTMLElement): Element {
    return el.closest("[data-radix-popper-content-wrapper]") ?? el;
}

/**
 * Copies `el` while it is whole. By the time it has left the document its scroll offsets are
 * gone, and so is whatever was rendered into it through a portal, such as a select's value.
 * `inner` are the overlays open inside it, which get copies of their own. Null if `el` is not
 * in the body.
 */
export function captureExit(el: HTMLElement, inner: HTMLElement[]): ExitSnapshot | null {
    let top = el;
    while (top.parentElement && top.parentElement !== document.body) top = top.parentElement;
    if (!top.parentElement) return null;
    const rect = el.getBoundingClientRect();
    const { ghost, scrolled } = copyOverlay(el, inner);
    const markers: Comment[] = [];
    const local = positioned(el);
    if (local !== top) {
        const inner = document.createComment("exit-ghost");
        local.after(inner);
        markers.push(inner);
    }
    const marker = document.createComment("exit-ghost");
    markedOverlays.set(marker, el);
    // An overlay inside another one that is closing too goes above that one's copy.
    let after: ChildNode = top;
    while (after.nextSibling && markedOverlays.get(after.nextSibling)?.contains(el)) {
        after = after.nextSibling;
    }
    after.after(marker);
    markers.push(marker);
    return { rect, markers, ghost, scrolled };
}

/** Removes the places kept for a copy. The one a copy took is no longer there. */
export function releaseExit(snapshot: ExitSnapshot): void {
    for (const marker of snapshot.markers) marker.remove();
}

/**
 * Renames every id in the copy along with the references to it. Dropping them would break the
 * icons' clip paths; keeping them would let a new dialog take its label from the old one.
 */
function renameIds(nodes: Element[]): void {
    const suffix = `-exit-${++ghostCount}`;
    const ids = new Set(nodes.map((node) => node.id).filter(Boolean));
    const rename = (id: string) => (ids.has(id) ? id + suffix : id);
    for (const node of nodes) {
        for (const attr of node.attributes) {
            const { name, value } = attr;
            let next = value;
            if (name === "id") next = rename(value);
            else if (ID_LIST_ATTRIBUTES.has(name)) next = value.split(/\s+/).map(rename).join(" ");
            else if (name === "href" || name === "xlink:href") {
                if (value.startsWith("#")) next = `#${rename(value.slice(1))}`;
            } else if (value.includes("url(")) {
                next = value.replace(
                    /url\((["']?)#([^"')]+)\1\)/g,
                    (_, quote: string, id: string) => `url(${quote}#${rename(id)}${quote})`,
                );
            }
            if (next !== value) attr.value = next;
        }
    }
}

function emptyMedia(node: Element): void {
    if (!node.matches("iframe, webview, video, audio, source")) return;
    for (const name of ["src", "srcdoc", "srcset"]) node.removeAttribute(name);
}

/** Controls restyle their icons and hints along with themselves. Rows and text areas don't. */
const CONTROLS =
    "button, a, [role=button], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=option]";
/** What Tailwind restyles when the group around it is hovered or focused. */
const GROUP_STYLED = "[class*='group-hover'], [class*='group-focus']";
const LIT_STYLES = [
    "color",
    "background-color",
    "border-color",
    "box-shadow",
    "outline",
    "opacity",
    "text-decoration-line",
    "scrollbar-color",
] as const;
/** An overlay closed while it opens fades out from the opacity it had reached. */
const ROOT_STYLES = ["opacity", "scrollbar-color"] as const;

/** The copy can't be hovered or focused, so it would drop those looks as its fade starts. */
function keepLitStyles(originals: Element[], nodes: Element[]): void {
    const lit = new Set(
        originals
            .filter((node) => node.matches(":hover, :focus"))
            .flatMap((node) => (node.matches(CONTROLS) ? withDescendants(node) : [node])),
    );
    originals.forEach((node, i) => {
        const copy = nodes[i];
        if (i > 0 && !lit.has(node) && !node.matches(GROUP_STYLED)) return;
        if (!(copy instanceof HTMLElement || copy instanceof SVGElement)) return;
        const style = getComputedStyle(node);
        const names = i === 0 ? ROOT_STYLES : LIT_STYLES;
        for (const name of names) copy.style.setProperty(name, style.getPropertyValue(name));
    });
}

function copyOverlay(
    el: HTMLElement,
    inner: HTMLElement[],
): Pick<ExitSnapshot, "ghost" | "scrolled"> {
    const ghost = el.cloneNode(true) as HTMLElement;
    // Same order as the copy's nodes.
    const originals = withDescendants(el);
    const nodes = withDescendants(ghost);
    const scrolled = originals.flatMap((node, i) =>
        node.scrollTop || node.scrollLeft
            ? [{ node: nodes[i], top: node.scrollTop, left: node.scrollLeft }]
            : [],
    );
    keepLitStyles(originals, nodes);
    renameIds(nodes);
    nodes.forEach(emptyMedia);
    for (const overlay of inner) nodes[originals.indexOf(positioned(overlay))]?.remove();
    // A picker's copy still fading inside a dialog doesn't belong in the dialog's own copy.
    ghost.querySelectorAll("[data-exit-ghost]").forEach((nested) => nested.remove());
    return { ghost, scrolled };
}

/**
 * Puts the fading copy in the closed overlay's place. Returns null, leaving nothing behind,
 * when there is nothing to animate. `onRemoved` runs once the copy is gone.
 */
export function leaveExitGhost(
    { rect, markers, ghost, scrolled }: ExitSnapshot,
    onRemoved: () => void,
): HTMLElement | null {
    const marker = markers.find((candidate) => candidate.isConnected);
    if (!marker) return null;
    ghost.setAttribute("inert", "");
    ghost.setAttribute("aria-hidden", "true");
    ghost.setAttribute("data-exit-ghost", "");
    ghost.removeAttribute("data-state");
    // Code that looks an open overlay up by its slot must not find the copy.
    ghost.removeAttribute("data-slot");
    Object.assign(ghost.style, {
        position: "fixed",
        left: `${rect.left}px`,
        top: `${rect.top}px`,
        right: "auto",
        bottom: "auto",
        width: `${rect.width}px`,
        height: `${rect.height}px`,
        margin: "0",
        maxHeight: "none",
        transform: "none",
        translate: "none",
    });
    marker.replaceWith(ghost);

    const { animationName, animationDuration } = getComputedStyle(ghost);
    if (!animationName || animationName === "none") {
        ghost.remove();
        return null;
    }
    for (const { node, top, left } of scrolled) {
        Object.assign(node, { scrollTop: top, scrollLeft: left });
    }
    if (marker !== markers.at(-1)) {
        // Inside a transformed dialog, fixed positions don't count from the window.
        const actual = ghost.getBoundingClientRect();
        ghost.style.left = `${2 * rect.left - actual.left}px`;
        ghost.style.top = `${2 * rect.top - actual.top}px`;
    }

    let removed = false;
    const remove = () => {
        if (removed) return;
        removed = true;
        clearTimeout(timer);
        ghost.remove();
        onRemoved();
    };
    const onAnimationOver = (event: Event) => {
        if (event.target === ghost) remove();
    };
    ghost.addEventListener("animationend", onAnimationOver);
    ghost.addEventListener("animationcancel", onAnimationOver);
    const timer = setTimeout(remove, parseFloat(animationDuration) * 1000 + REMOVAL_GRACE_MS);
    return ghost;
}
