/**
 * Closed overlays unmount at once, so focus, keys and clicks behave as if there were no
 * animation. What fades out is a lifeless copy left in the same place (see `global.css`).
 */

export interface ExitSnapshot {
    rect: DOMRect;
    /** Where the copy goes: above what the overlay covered, below what opens in its place. */
    marker: Comment;
    /** The overlay itself and its descendants, where scrolled. */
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

/** Records what is lost once `el` leaves the document. Null if it is not in the body. */
export function captureExit(el: HTMLElement): ExitSnapshot | null {
    let top = el;
    while (top.parentElement && top.parentElement !== document.body) top = top.parentElement;
    if (!top.parentElement) return null;
    const rect = el.getBoundingClientRect();
    const scrolled = withDescendants(el).flatMap((node) =>
        node.scrollTop || node.scrollLeft
            ? [{ node, top: node.scrollTop, left: node.scrollLeft }]
            : [],
    );
    const marker = document.createComment("exit-ghost");
    markedOverlays.set(marker, el);
    // An overlay inside another one that is closing too goes above that one's copy.
    let after: ChildNode = top;
    while (after.nextSibling && markedOverlays.get(after.nextSibling)?.contains(el)) {
        after = after.nextSibling;
    }
    after.after(marker);
    return { rect, marker, scrolled };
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

/**
 * Replaces the marker with a fading copy of the closed `el`. Returns null, leaving nothing
 * behind, when there is nothing to animate. `onRemoved` runs once the copy is gone.
 */
export function leaveExitGhost(
    el: HTMLElement,
    { rect, marker, scrolled }: ExitSnapshot,
    onRemoved: () => void,
): HTMLElement | null {
    if (!marker.isConnected) return null;
    const ghost = el.cloneNode(true) as HTMLElement;
    // Same order as the copy's nodes. Overlays that were inside `el` may have left it by now.
    const originals = withDescendants(el);
    const nodes = withDescendants(ghost);
    renameIds(nodes);
    nodes.forEach(emptyMedia);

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
        const copy = nodes[originals.indexOf(node)] as Element | undefined;
        if (copy) Object.assign(copy, { scrollTop: top, scrollLeft: left });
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
