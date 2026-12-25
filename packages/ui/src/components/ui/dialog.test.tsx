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
                "p-4",
                "gap-3",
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

test("a form dialog has compact text", async () => {
    await render(plainDialog);
    expect(missing("dialog-title", ["text-[13px]"])).toEqual([]);
    expect(missing("dialog-description", ["text-xs"])).toEqual([]);
});

const messageDialog = (
    <Dialog open>
        <DialogContent message>
            <DialogTitle>Title</DialogTitle>
            <DialogDescription>Text</DialogDescription>
            <DialogFooter showCloseButton />
        </DialogContent>
    </Dialog>
);

for (const [slot, node] of [
    ["dialog", messageDialog],
    ["alert-dialog", alertDialog],
] as const) {
    test(`${slot}: a message has full-size text (TSK-87)`, async () => {
        await render(node);
        expect(missing(`${slot}-title`, ["text-lg"])).toEqual([]);
        expect(missing(`${slot}-description`, ["text-sm"])).toEqual([]);
    });
}

test("a form opened from a message dialog keeps its compact text", async () => {
    await render(
        <Dialog open>
            <DialogContent message>{plainDialog}</DialogContent>
        </Dialog>,
    );
    expect(missing("dialog-title", ["text-[13px]"])).toEqual([]);
});

test("alert dialog buttons are large, and Cancel is secondary", async () => {
    await render(alertDialog);
    expect(bySlot("alert-dialog-cancel").dataset).toMatchObject({
        variant: "secondary",
        size: "lg",
    });
    expect(bySlot("alert-dialog-action").dataset).toMatchObject({ variant: "default", size: "lg" });
});

test("the footer's own Close button is large in a message", async () => {
    await render(messageDialog);
    expect(bySlot("dialog-footer").querySelector("button")?.dataset.size).toBe("lg");
});

test("the footer's own Close button is small and secondary", async () => {
    await render(plainDialog);
    const close = bySlot("dialog-footer").querySelector("button");
    expect(close?.dataset).toMatchObject({ variant: "secondary", size: "sm" });
});
