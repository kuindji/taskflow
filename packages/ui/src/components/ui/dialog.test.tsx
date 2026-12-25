import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogTitle,
} from "./alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "./dialog";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(async () => {
    await act(async () => root.unmount());
    document.body.replaceChildren();
});

async function render(node: ReactNode): Promise<void> {
    await act(async () => root.render(node));
}

function bySlot(slot: string): HTMLElement {
    const el = document.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
    if (!el) throw new Error(`no ${slot}`);
    return el;
}

function missing(slot: string, names: string[]): string[] {
    const { classList } = bySlot(slot);
    return names.filter((name) => !classList.contains(name));
}

const plainDialog = (
    <Dialog open>
        <DialogContent>
            <DialogTitle>Title</DialogTitle>
            <DialogDescription>Text</DialogDescription>
            <DialogFooter showCloseButton />
        </DialogContent>
    </Dialog>
);

const alertDialog = (
    <AlertDialog open>
        <AlertDialogContent>
            <AlertDialogTitle>Title</AlertDialogTitle>
            <AlertDialogDescription>Text</AlertDialogDescription>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction>Go</AlertDialogAction>
        </AlertDialogContent>
    </AlertDialog>
);

for (const [slot, node] of [
    ["dialog", plainDialog],
    ["alert-dialog", alertDialog],
] as const) {
    test(`${slot}: quiet surface, backdrop and text`, async () => {
        await render(node);
        expect(
            missing(`${slot}-content`, [
                "rounded-[10px]",
                "bg-card",
                "p-5",
                "gap-4",
                "sm:max-w-120",
                "dialog-size",
                "dialog-shadow",
            ]),
        ).toEqual([]);
        // Dialogs can lie over toolbars that drag the window.
        expect(missing(`${slot}-content`, ["[-webkit-app-region:no-drag]"])).toEqual([]);
        expect(bySlot(`${slot}-content`).className).not.toContain("zoom-in");
        expect(missing(`${slot}-overlay`, ["bg-black/30", "dark:bg-black/37"])).toEqual([]);
        expect(missing(`${slot}-description`, ["text-ansi-comment"])).toEqual([]);
    });
}

for (const [slot, node] of [
    ["dialog", plainDialog],
    ["alert-dialog", alertDialog],
] as const) {
    test(`${slot}: one title and text size (TSK-94)`, async () => {
        await render(node);
        expect(missing(`${slot}-title`, ["text-[15px]"])).toEqual([]);
        expect(missing(`${slot}-description`, ["text-xs"])).toEqual([]);
    });
}

const compactDialog = (inside: ReactNode) => (
    <Dialog open>
        <DialogContent compact>
            <DialogTitle>Panel</DialogTitle>
            {inside}
        </DialogContent>
    </Dialog>
);

test("a compact panel stays as dense as the menus", async () => {
    await render(compactDialog(null));
    expect(missing("dialog-content", ["p-4", "gap-3"])).toEqual([]);
    expect(bySlot("dialog-content").classList.contains("dialog-size")).toBe(false);
    expect(missing("dialog-title", ["text-[13px]"])).toEqual([]);
});

test("a dialog opened from a compact panel has the dialog size", async () => {
    await render(compactDialog(alertDialog));
    expect(missing("alert-dialog-content", ["dialog-size"])).toEqual([]);
    expect(missing("alert-dialog-title", ["text-[15px]"])).toEqual([]);
});

test("alert dialog buttons are the dialog's size, and Cancel is secondary", async () => {
    await render(alertDialog);
    expect(bySlot("alert-dialog-cancel").dataset).toMatchObject({
        variant: "secondary",
        size: "sm",
    });
    expect(bySlot("alert-dialog-action").dataset).toMatchObject({ variant: "default", size: "sm" });
});

test("the footer's own Close button is small and secondary", async () => {
    await render(plainDialog);
    const close = bySlot("dialog-footer").querySelector("button");
    expect(close?.dataset).toMatchObject({ variant: "secondary", size: "sm" });
});

test("a popover inside a dialog's element goes back to the size of menus", async () => {
    await render(
        <Popover open>
            <PopoverTrigger>Model</PopoverTrigger>
            <PopoverContent>Models</PopoverContent>
        </Popover>,
    );
    expect(missing("popover-content", ["in-[.dialog-size]:menu-size"])).toEqual([]);
});
