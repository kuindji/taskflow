import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
    AlertDialog,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { isDialogOpen } from "./global-shortcuts";
import { overlayRects, subscribeOverlays } from "./overlay-registry";
import { ghostAnimation, stubGhostAnimation } from "./test-exit-ghost";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let restoreStyles: () => void;
let container: HTMLDivElement;
let root: Root;
let unsubscribe: (() => void) | undefined;

beforeEach(() => {
    restoreStyles = stubGhostAnimation();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(async () => {
    unsubscribe?.();
    unsubscribe = undefined;
    // One inside a dialog leaves the document with it, and only its timer would end it then.
    ghosts().forEach(finish);
    await act(async () => root.unmount());
    ghosts().forEach(finish);
    restoreStyles();
    document.body.replaceChildren();
    expect(overlayRects()).toHaveLength(0);
});

function ghosts(): HTMLElement[] {
    return [...document.querySelectorAll<HTMLElement>("[data-exit-ghost]")];
}

function liveItem(): HTMLElement | undefined {
    return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (item) => !item.closest("[data-exit-ghost]"),
    );
}

function finish(ghost: HTMLElement): void {
    ghost.dispatchEvent(new Event("animationend", { bubbles: true }));
}

/** Longer than Radix's focus timer, shorter than a ghost's life. */
async function settle(): Promise<void> {
    await act(async () => {
        await Bun.sleep(15);
    });
}

async function render(node: ReactNode): Promise<void> {
    await act(async () => root.render(node));
}

function byId(id: string): HTMLElement {
    const el = document.getElementById(id);
    if (!el) throw new Error(`no #${id}`);
    return el;
}

function sendContextMenu(id: string, clientX: number, clientY: number): void {
    byId(id).dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX, clientY }),
    );
}

async function rightClick(id: string, x = 10, y = 20): Promise<void> {
    await act(async () => sendContextMenu(id, x, y));
}

function pressEscape(): void {
    document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
}

async function escape(): Promise<void> {
    await act(async () => pressEscape());
}

function RowMenu({ contentRef }: { contentRef?: (el: HTMLDivElement | null) => void }) {
    return (
        <ContextMenu>
            <ContextMenuTrigger asChild>
                <button type="button" id="row">
                    Row
                </button>
            </ContextMenuTrigger>
            <ContextMenuContent ref={contentRef}>
                <ContextMenuItem>Pin task</ContextMenuItem>
            </ContextMenuContent>
        </ContextMenu>
    );
}

function Confirm({ name, open }: { name: string; open: boolean }) {
    return (
        <AlertDialog open={open}>
            <AlertDialogContent>
                <AlertDialogTitle>{name} title</AlertDialogTitle>
                <AlertDialogDescription>{name} text</AlertDialogDescription>
            </AlertDialogContent>
        </AlertDialog>
    );
}

/** A picker whose list is rendered inside the dialog, as the font and model pickers do. */
function PickerDialog({ picking = true }: { picking?: boolean }) {
    const [dialog, setDialog] = useState<HTMLElement | null>(null);
    return (
        <Dialog open>
            <DialogContent aria-describedby={undefined} ref={setDialog}>
                <DialogTitle>Settings</DialogTitle>
                <Popover open={picking}>
                    <PopoverTrigger>Model</PopoverTrigger>
                    <PopoverContent container={dialog}>
                        <pre>models</pre>
                    </PopoverContent>
                </Popover>
                <footer>Footer</footer>
            </DialogContent>
        </Dialog>
    );
}

test("closing a menu leaves one inert copy until its fade ends", async () => {
    await render(<RowMenu />);
    await rightClick("row");
    expect(ghosts()).toHaveLength(0);
    await escape();

    expect(document.querySelector('[data-slot="context-menu-content"]')).toBeNull();
    expect(ghosts()).toHaveLength(1);
    const [ghost] = ghosts();
    expect(ghost.textContent).toBe("Pin task");
    expect(ghost.hasAttribute("inert")).toBe(true);
    expect(ghost.getAttribute("aria-hidden")).toBe("true");
    expect(ghost.hasAttribute("data-state")).toBe(false);
    expect(ghost.style.position).toBe("fixed");
    expect(overlayRects()).toHaveLength(1);

    // A descendant's animation ending is not the ghost's own.
    ghost.firstElementChild?.dispatchEvent(new Event("animationend", { bubbles: true }));
    expect(ghosts()).toHaveLength(1);
    finish(ghost);
    expect(ghosts()).toHaveLength(0);
    expect(overlayRects()).toHaveLength(0);
});

test("a copy whose animation events never fire is still removed", async () => {
    ghostAnimation.duration = "0.01s";
    await render(<RowMenu />);
    await rightClick("row");
    await escape();
    expect(ghosts()).toHaveLength(1);
    await Bun.sleep(140);
    expect(ghosts()).toHaveLength(0);
    expect(overlayRects()).toHaveLength(0);
});

test("without an animation nothing is left in the document", async () => {
    ghostAnimation.name = "none";
    await render(<RowMenu />);
    await rightClick("row");
    await escape();
    expect(ghosts()).toHaveLength(0);
    expect(overlayRects()).toHaveLength(0);
    const comments = [...document.body.childNodes].filter((n) => n.nodeType === Node.COMMENT_NODE);
    expect(comments).toHaveLength(0);
});

test("re-rendering an open menu with a new ref leaves no copy and one registration", async () => {
    await render(<RowMenu contentRef={() => {}} />);
    await rightClick("row");
    const nodes = document.body.childNodes.length;
    for (let i = 0; i < 3; i++) await render(<RowMenu contentRef={() => {}} />);
    expect(ghosts()).toHaveLength(0);
    expect(overlayRects()).toHaveLength(1);
    expect(document.body.childNodes).toHaveLength(nodes);
    await escape();
    expect(ghosts()).toHaveLength(1);
    expect(overlayRects()).toHaveLength(1);
});

test("the overlay keeps covering its rectangle until the copy is gone", async () => {
    await render(<RowMenu />);
    await rightClick("row");
    const content = document.querySelector<HTMLElement>('[data-slot="context-menu-content"]');
    if (!content) throw new Error("no menu");
    const rect = new DOMRect(10, 20, 120, 80);
    content.getBoundingClientRect = () => (content.isConnected ? rect : new DOMRect());
    const seen: number[] = [];
    unsubscribe = subscribeOverlays(() => seen.push(overlayRects().length));
    // Between Radix marking the menu closed and unmounting it, nothing may report a gap.
    content.dataset.state = "closed";
    expect(overlayRects()).toEqual([rect]);
    await escape();
    const [ghost] = ghosts();
    expect(ghost.style.left).toBe("10px");
    expect(ghost.style.top).toBe("20px");
    expect(ghost.style.width).toBe("120px");
    expect(ghost.style.height).toBe("80px");
    expect(seen.length).toBeGreaterThan(0);
    expect(seen).not.toContain(0);
    finish(ghost);
    expect(seen.at(-1)).toBe(0);
});

test("right-clicking the same row during the fade opens a focused menu at the new point", async () => {
    await render(<RowMenu />);
    byId("row").focus();
    await rightClick("row", 10, 20);
    await settle();
    // Synchronous: the first menu's focus timer runs after the second menu opened.
    act(pressEscape);
    act(() => sendContextMenu("row", 300, 200));
    await settle();

    expect(ghosts()).toHaveLength(1);
    const menu = document.querySelector('[data-slot="context-menu-content"]');
    expect(menu).not.toBeNull();
    expect(menu?.contains(document.activeElement)).toBe(true);
    const anchor = document.querySelector<HTMLElement>("body > span[aria-hidden]");
    expect(anchor?.style.left).toBe("300px");
    expect(anchor?.style.top).toBe("200px");

    // The first menu's callback must not have used up the second one's focus state.
    await escape();
    await settle();
    expect(document.activeElement?.id).toBe("row");
});

test("focus taken right after a dropdown closes is not pulled back to the trigger", async () => {
    await render(
        <div>
            <input id="outside" />
            <DropdownMenu>
                <DropdownMenuTrigger id="trigger">Run</DropdownMenuTrigger>
                <DropdownMenuContent>
                    <DropdownMenuItem>Codex</DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
        </div>,
    );
    const open = async () => {
        await act(async () => {
            byId("trigger").focus();
            byId("trigger").dispatchEvent(
                new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
            );
        });
        await settle();
    };
    // Synchronous, so that no timer runs between the close and what follows.
    const select = () => act(() => liveItem()?.click());
    await open();
    select();
    byId("outside").focus();
    await settle();
    expect(document.activeElement?.id).toBe("outside");

    // Nobody took it: it still goes back to the trigger.
    await open();
    select();
    await settle();
    expect(document.activeElement?.id).toBe("trigger");
});

test("a dialog opened during another's fade is labelled by its own elements", async () => {
    const pair = (first: boolean) => (
        <>
            <Confirm name="First" open={first} />
            <Confirm name="Second" open={!first} />
        </>
    );
    await render(pair(true));
    await render(pair(false));
    expect(ghosts().some((g) => g.textContent?.includes("First title"))).toBe(true);
    const dialog = document.querySelector('[data-slot="alert-dialog-content"]');
    const target = (attr: string) =>
        document.getElementById(dialog?.getAttribute(attr) ?? "")?.textContent;
    expect(target("aria-labelledby")).toBe("Second title");
    expect(target("aria-describedby")).toBe("Second text");
    const ids = [...document.querySelectorAll("[id]")].map((el) => el.id);
    expect(new Set(ids).size).toBe(ids.length);
});

test("reopening the same dialog during its fade finds the live title, not the copy's", async () => {
    await render(<Confirm name="Same" open />);
    await render(<Confirm name="Same" open={false} />);
    await render(<Confirm name="Same" open />);
    const dialog = document.querySelector('[data-slot="alert-dialog-content"]');
    const label = document.getElementById(dialog?.getAttribute("aria-labelledby") ?? "");
    expect(label && dialog?.contains(label)).toBe(true);
});

test("references inside the copy follow its renamed ids", async () => {
    await render(
        <Dialog open>
            <DialogContent aria-describedby={undefined}>
                <DialogTitle>Icons</DialogTitle>
                <svg>
                    <clipPath id="clip" />
                    <g clipPath="url(#clip)" />
                    <use href="#clip" />
                </svg>
                <label htmlFor="field">Name</label>
                <input id="field" aria-describedby="elsewhere" />
            </DialogContent>
        </Dialog>,
    );
    await render(null);
    const ghost = ghosts().find((g) => g.textContent?.includes("Icons"));
    const id = ghost?.querySelector("clipPath")?.id;
    expect(id).toBeTruthy();
    expect(id).not.toBe("clip");
    expect(ghost?.querySelector("g")?.getAttribute("clip-path")).toBe(`url(#${id})`);
    expect(ghost?.querySelector("use")?.getAttribute("href")).toBe(`#${id}`);
    const input = ghost?.querySelector("input");
    expect(ghost?.querySelector("label")?.getAttribute("for")).toBe(input?.id ?? "");
    expect(input?.getAttribute("aria-describedby")).toBe("elsewhere");
});

test("a dialog opened by a menu item sits above the menu's copy", async () => {
    function DeleteRow() {
        const [asking, setAsking] = useState(false);
        return (
            <>
                <ContextMenu>
                    <ContextMenuTrigger asChild>
                        <button type="button" id="row">
                            Row
                        </button>
                    </ContextMenuTrigger>
                    <ContextMenuContent>
                        <ContextMenuItem onSelect={() => setAsking(true)}>Delete</ContextMenuItem>
                    </ContextMenuContent>
                </ContextMenu>
                <Confirm name="Delete" open={asking} />
            </>
        );
    }
    await render(<DeleteRow />);
    await rightClick("row");
    await act(async () => {
        liveItem()?.click();
    });
    const [ghost] = ghosts();
    const dialog = document.querySelector('[data-slot="alert-dialog-content"]');
    if (!dialog) throw new Error("no dialog");
    expect(ghost.compareDocumentPosition(dialog)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

test("a scrolled menu keeps its scroll offset, and so do its scrolled parts", async () => {
    await render(
        <Dialog open>
            <DialogContent aria-describedby={undefined}>
                <DialogTitle>Log</DialogTitle>
                <pre>long</pre>
            </DialogContent>
        </Dialog>,
    );
    const content = document.querySelector<HTMLElement>('[data-slot="dialog-content"]');
    const pre = content?.querySelector("pre");
    if (!content || !pre) throw new Error("no dialog");
    content.scrollTop = 40;
    pre.scrollTop = 25;
    pre.scrollLeft = 5;
    await render(null);
    const ghost = ghosts().find((g) => g.textContent?.includes("Log"));
    expect(ghost?.scrollTop).toBe(40);
    expect(ghost?.querySelector("pre")?.scrollTop).toBe(25);
    expect(ghost?.querySelector("pre")?.scrollLeft).toBe(5);
});

test("a dialog shown only while its data exists still fades, and no longer counts as open", async () => {
    const dialog = (value: string | null) =>
        value && (
            <Dialog open>
                <DialogContent aria-describedby={undefined}>
                    <DialogTitle>{value}</DialogTitle>
                </DialogContent>
            </Dialog>
        );
    await render(dialog("Rename"));
    expect(isDialogOpen()).toBe(true);
    await render(dialog(null));
    expect(ghosts().some((g) => g.textContent?.includes("Rename"))).toBe(true);
    // The backdrop fades with it.
    expect(ghosts()).toHaveLength(2);
    expect(isDialogOpen()).toBe(false);
});

test("a select in a closing dialog keeps its value", async () => {
    // Radix puts the value in through a portal, which React empties as the dialog unmounts.
    await render(
        <Dialog open>
            <DialogContent aria-describedby={undefined}>
                <DialogTitle>New task</DialogTitle>
                <Select value="none">
                    <SelectTrigger>
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value="none">Don't start</SelectItem>
                    </SelectContent>
                </Select>
            </DialogContent>
        </Dialog>,
    );
    await render(null);
    const ghost = ghosts().find((g) => g.textContent?.includes("New task"));
    expect(ghost?.querySelector("[role=combobox]")?.textContent).toBe("Don't start");
});

test("the copy keeps the look of the row that had the focus", async () => {
    const sheet = document.createElement("style");
    sheet.textContent =
        "[role=menuitem]:focus { background-color: rgb(1, 2, 3); text-decoration-line: underline; }";
    document.head.appendChild(sheet);
    try {
        await render(
            <DropdownMenu open>
                <DropdownMenuTrigger>Open</DropdownMenuTrigger>
                <DropdownMenuContent>
                    <DropdownMenuItem>One</DropdownMenuItem>
                    <DropdownMenuItem>Two</DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>,
        );
        await act(async () => liveItem()?.focus());
        await render(null);
        const rows = [...ghosts()[0].querySelectorAll<HTMLElement>("[role=menuitem]")];
        expect(rows.map((row) => row.style.backgroundColor)).toEqual(["rgb(1, 2, 3)", ""]);
        expect(rows[0].style.getPropertyValue("text-decoration-line")).toBe("underline");
    } finally {
        sheet.remove();
    }
});

test("a focused area that isn't a control keeps its own look, without a pass over its content", async () => {
    const sheet = document.createElement("style");
    sheet.textContent =
        "[data-area]:focus { background-color: rgb(1, 2, 3); } [data-area] span { color: rgb(4, 5, 6); }";
    document.head.appendChild(sheet);
    try {
        await render(
            <Dialog open>
                <DialogContent aria-describedby={undefined}>
                    <DialogTitle>Prompt</DialogTitle>
                    <div data-area="" role="presentation" tabIndex={-1}>
                        <span>token</span>
                    </div>
                </DialogContent>
            </Dialog>,
        );
        await act(async () => document.querySelector<HTMLElement>("[data-area]")?.focus());
        await render(null);
        const copy = ghosts().find((ghost) => ghost.textContent?.includes("Prompt"));
        const area = copy?.querySelector<HTMLElement>("[data-area]");
        expect(area?.style.backgroundColor).toBe("rgb(1, 2, 3)");
        expect(area?.querySelector("span")?.hasAttribute("style")).toBe(false);
    } finally {
        sheet.remove();
    }
});

test("what shows through a lit group around it stays, and so does a visible scrollbar", async () => {
    const sheet = document.createElement("style");
    sheet.textContent =
        ".group:focus { scrollbar-color: red blue; } .group:focus .group-focus\\:opacity-100 { opacity: 1; }";
    document.head.appendChild(sheet);
    try {
        await render(
            <Dialog open>
                <DialogContent aria-describedby={undefined}>
                    <DialogTitle>Themes</DialogTitle>
                    <div className="group" role="presentation" tabIndex={-1}>
                        <button type="button" className="opacity-0 group-focus:opacity-100">
                            Delete
                        </button>
                    </div>
                </DialogContent>
            </Dialog>,
        );
        await act(async () => document.querySelector<HTMLElement>(".group[tabindex]")?.focus());
        await render(null);
        const copy = ghosts().find((ghost) => ghost.textContent?.includes("Themes"));
        const group = copy?.querySelector<HTMLElement>(".group[tabindex]");
        expect(group?.querySelector("button")?.style.opacity).toBe("1");
        expect(group?.style.getPropertyValue("scrollbar-color")).toBe("red blue");
    } finally {
        sheet.remove();
    }
});

test("a menu that scrolls itself keeps its scrollbar, and nothing else is fixed on its copy", async () => {
    const sheet = document.createElement("style");
    sheet.textContent = "[role=menu]:focus { scrollbar-color: red blue; opacity: 0.5; }";
    document.head.appendChild(sheet);
    try {
        await render(
            <DropdownMenu open>
                <DropdownMenuTrigger>Open</DropdownMenuTrigger>
                <DropdownMenuContent>
                    <DropdownMenuItem>One</DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>,
        );
        await act(async () => document.querySelector<HTMLElement>("[role=menu]")?.focus());
        await render(null);
        const [copy] = ghosts();
        expect(copy.style.getPropertyValue("scrollbar-color")).toBe("red blue");
        expect(copy.style.opacity).toBe("");
    } finally {
        sheet.remove();
    }
});

test("embedded pages and media in the copy have nothing to load", async () => {
    await render(
        <Dialog open>
            <DialogContent aria-describedby={undefined}>
                <DialogTitle>Media</DialogTitle>
                <iframe title="page" srcDoc="<p>hi</p>" />
                <video src="blob:video">
                    <source src="blob:source" />
                </video>
                <audio src="blob:audio" />
            </DialogContent>
        </Dialog>,
    );
    await render(null);
    const ghost = ghosts().find((g) => g.textContent?.includes("Media"));
    expect(ghost?.querySelector("iframe, video, audio")).not.toBeNull();
    expect(ghost?.querySelector("[src], [srcdoc]")).toBeNull();
});

test("closing a dialog with a scrolled picker inside it fades both, the picker on top", async () => {
    await render(<PickerDialog />);
    const dialog = document.querySelector('[data-slot="dialog-content"]');
    const list = dialog?.querySelector("pre");
    const footer = dialog?.querySelector("footer");
    if (!list || !footer) throw new Error("the picker is not inside the dialog");
    list.scrollTop = 30;
    footer.scrollTop = 7;
    await render(null);

    const picker = ghosts().find((g) => g.textContent === "models");
    const settings = ghosts().find((g) => g.textContent?.includes("Settings"));
    if (!picker || !settings) throw new Error("a copy is missing");
    expect(picker.querySelector("pre")?.scrollTop).toBe(30);
    expect(settings.querySelector("footer")?.scrollTop).toBe(7);
    expect(settings.compareDocumentPosition(picker)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    ghosts().forEach(finish);
    expect(overlayRects()).toHaveLength(0);
});

test("a picker reopened inside its dialog during the fade sits above the old copy", async () => {
    await render(<PickerDialog />);
    const dialog = document.querySelector('[data-slot="dialog-content"]');
    await render(<PickerDialog picking={false} />);
    await render(<PickerDialog />);
    const [ghost] = ghosts();
    const list = document.querySelector('[data-slot="popover-content"]');
    if (!list) throw new Error("no picker");
    expect(ghosts()).toHaveLength(1);
    expect(dialog?.contains(ghost)).toBe(true);
    expect(ghost.compareDocumentPosition(list)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    finish(ghost);
    // Two overlays of the dialog and the open list: no marker, copy or registration is left.
    expect(overlayRects()).toHaveLength(3);
    const comments = document.createTreeWalker(document.body, NodeFilter.SHOW_COMMENT);
    expect(comments.nextNode()).toBeNull();
});

test("a copy inside a transformed dialog stays where the picker was", async () => {
    await render(<PickerDialog />);
    const list = document.querySelector<HTMLElement>('[data-slot="popover-content"]');
    if (!list) throw new Error("no picker");
    list.getBoundingClientRect = () => new DOMRect(300, 200, 100, 80);
    // A transformed ancestor is what `position: fixed` counts from: here, one at (120, 50).
    const real = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function () {
        if (!this.hasAttribute("data-exit-ghost")) return real.call(this);
        const { left, top } = this.style;
        return new DOMRect(parseFloat(left) + 120, parseFloat(top) + 50, 100, 80);
    };
    try {
        await render(<PickerDialog picking={false} />);
        const [ghost] = ghosts();
        expect(ghost.getBoundingClientRect().left).toBe(300);
        expect(ghost.getBoundingClientRect().top).toBe(200);
    } finally {
        HTMLElement.prototype.getBoundingClientRect = real;
    }
});

test("a dialog closed while a picker's copy fades inside it doesn't copy the copy", async () => {
    await render(<PickerDialog />);
    await render(<PickerDialog picking={false} />);
    const [picker] = ghosts();
    await render(null);
    // The dialog and its backdrop.
    expect(ghosts()).toHaveLength(2);
    expect(ghosts().some((g) => g.querySelector("pre, [data-exit-ghost]"))).toBe(false);
    finish(picker);
    ghosts().forEach(finish);
    expect(overlayRects()).toHaveLength(0);
});
