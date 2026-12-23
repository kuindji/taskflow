/**
 * Stops everything typed, pasted, dropped or clicked in the page while it is covered. The
 * listeners are on the window from the start, so they run before every other one.
 */

const COVER_SELECTOR = "[data-restart-cover]";
const FOCUSABLE_SELECTOR = "button:not([disabled])";
/** Radix moves the focus back into an open dialog when it sees the last two. */
const BLOCKED_EVENTS = [
    "keydown",
    "keypress",
    "keyup",
    "beforeinput",
    "paste",
    "cut",
    "dragover",
    "drop",
    "pointerdown",
    "mousedown",
    "focusin",
    "focusout",
];

let blocked = false;
let focusedBefore: HTMLElement | null = null;

function moveFocusInCover(cover: Element, back: boolean): void {
    const buttons = [...cover.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)];
    const current = buttons.findIndex((button) => button === document.activeElement);
    const step = back ? -1 : 1;
    const next = current === -1 ? (back ? -1 : 0) : (current + step) % buttons.length;
    buttons.at(next)?.focus();
}

/** A closing dialog hands the focus back to the page: that element gets it after the cover. */
function returnFocusToCover(target: HTMLElement): void {
    if (!focusedBefore?.isConnected) focusedBefore = target;
    const cover = document.querySelector<HTMLElement>(COVER_SELECTOR);
    if (cover) cover.focus();
    else target.blur();
}

function stopInput(event: Event): void {
    if (!blocked) return;
    event.stopImmediatePropagation();
    const cover = event.target instanceof Element ? event.target.closest(COVER_SELECTOR) : null;
    if (!cover && event.type === "focusin" && event.target instanceof HTMLElement) {
        returnFocusToCover(event.target);
        return;
    }
    // The cover's own buttons still work with the mouse and the keyboard.
    if (cover && event.type !== "drop" && event.type !== "dragover") {
        if (event.type !== "keydown" || (event as KeyboardEvent).key !== "Tab") return;
        moveFocusInCover(cover, (event as KeyboardEvent).shiftKey);
    }
    event.preventDefault();
}

for (const type of BLOCKED_EVENTS) {
    window.addEventListener(type, stopInput, { capture: true, passive: false });
}

export function blockInput(): void {
    if (blocked) return;
    const focused = document.activeElement;
    focusedBefore = focused instanceof HTMLElement && focused !== document.body ? focused : null;
    // Before the block, so that text still being composed is taken over.
    focusedBefore?.blur();
    blocked = true;
}

export function allowInput(): void {
    if (!blocked) return;
    blocked = false;
    if (focusedBefore?.isConnected) focusedBefore.focus();
    focusedBefore = null;
}
