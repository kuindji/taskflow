import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
} from "./dropdown-menu";
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSub,
    ContextMenuSubContent,
    ContextMenuSubTrigger,
    ContextMenuTrigger,
} from "./context-menu";
import { useMenuClose } from "./menu-shared";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";
import { Select, SelectContent, SelectItem, SelectTrigger } from "./select";

// @ts-expect-error react act env flag, no upstream type for this global
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
    document.body.replaceChildren();
});

function keyDown(target: Element | Document, key: string, init: KeyboardEventInit = {}) {
    target.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
    );
}

function PanelControls({ onRun }: { onRun: (value: string) => void }) {
    const closeMenu = useMenuClose();
    const [tools, setTools] = useState("read");

    return (
        <div>
            <button type="button" role="combobox" aria-label="Model picker">
                Default
            </button>
            <input
                aria-label="Tools"
                value={tools}
                onChange={(event) => setTools(event.target.value)}
            />
            <button
                type="button"
                onClick={() => {
                    onRun(tools);
                    closeMenu();
                }}>
                Run
            </button>
        </div>
    );
}

describe("DropdownMenu primitives", () => {
    test("clicking a clickable SubTrigger runs onActivate and closes the menu", async () => {
        let activated = 0;
        let openState = true;

        await act(async () => {
            root.render(
                <DropdownMenu defaultOpen onOpenChange={(next) => (openState = next)}>
                    <DropdownMenuTrigger>Run</DropdownMenuTrigger>
                    <DropdownMenuContent>
                        <DropdownMenuSub>
                            <DropdownMenuSubTrigger onActivate={() => (activated += 1)}>
                                Code Review
                            </DropdownMenuSubTrigger>
                            <DropdownMenuSubContent>
                                <DropdownMenuItem>Codex</DropdownMenuItem>
                            </DropdownMenuSubContent>
                        </DropdownMenuSub>
                    </DropdownMenuContent>
                </DropdownMenu>,
            );
        });

        const trigger = document.querySelector<HTMLElement>(
            '[data-slot="dropdown-menu-sub-trigger"]',
        );
        expect(trigger).not.toBeNull();

        await act(async () => {
            trigger?.click();
        });

        expect(activated).toBe(1);
        expect(openState).toBe(false);
        expect(document.querySelector('[data-slot="dropdown-menu-content"]')).toBeNull();
    });

    test("Enter and idle Space activate a clickable SubTrigger, while Space during typeahead does not", async () => {
        let activated = 0;

        await act(async () => {
            root.render(
                <DropdownMenu defaultOpen modal={false}>
                    <DropdownMenuTrigger>Run</DropdownMenuTrigger>
                    <DropdownMenuContent>
                        <DropdownMenuItem>Alpha</DropdownMenuItem>
                        <DropdownMenuSub>
                            <DropdownMenuSubTrigger onActivate={() => (activated += 1)}>
                                Build app
                            </DropdownMenuSubTrigger>
                            <DropdownMenuSubContent>
                                <DropdownMenuItem>Codex</DropdownMenuItem>
                            </DropdownMenuSubContent>
                        </DropdownMenuSub>
                    </DropdownMenuContent>
                </DropdownMenu>,
            );
        });

        const content = document.querySelector<HTMLElement>('[data-slot="dropdown-menu-content"]');
        const subTrigger = document.querySelector<HTMLElement>(
            '[data-slot="dropdown-menu-sub-trigger"]',
        );
        expect(content).not.toBeNull();
        expect(subTrigger).not.toBeNull();

        // Simulate typing "b" to typeahead-focus "Build app", then pressing Space within 1s.
        await act(async () => {
            content?.focus();
            if (content) keyDown(content, "b");
            await Bun.sleep(10);
        });
        expect(document.activeElement === subTrigger).toBe(true);

        await act(async () => {
            if (subTrigger) keyDown(subTrigger, " ");
        });
        expect(activated).toBe(0);
        expect(document.querySelector('[data-slot="dropdown-menu-content"]')).not.toBeNull();

        // ArrowDown resets typeahead, then idle Space activates.
        await act(async () => {
            if (subTrigger) keyDown(subTrigger, "ArrowDown");
            subTrigger?.focus();
            if (subTrigger) keyDown(subTrigger, " ");
        });
        expect(activated).toBe(1);
        expect(document.querySelector('[data-slot="dropdown-menu-content"]')).toBeNull();
    });

    test("ArrowRight opens an interactive SubContent in a portal, focuses its first control, supports Tab/input/ArrowLeft, and Run closes the menu", async () => {
        const runs: string[] = [];

        await act(async () => {
            root.render(
                <DropdownMenu defaultOpen modal={false}>
                    <DropdownMenuTrigger>Run</DropdownMenuTrigger>
                    <DropdownMenuContent>
                        <DropdownMenuSub>
                            <DropdownMenuSubTrigger onActivate={() => runs.push("default")}>
                                Pi
                            </DropdownMenuSubTrigger>
                            <DropdownMenuSubContent interactive>
                                <PanelControls onRun={(val) => runs.push(val)} />
                            </DropdownMenuSubContent>
                        </DropdownMenuSub>
                    </DropdownMenuContent>
                </DropdownMenu>,
            );
        });

        const content = document.querySelector<HTMLElement>('[data-slot="dropdown-menu-content"]');
        const subTrigger = document.querySelector<HTMLElement>(
            '[data-slot="dropdown-menu-sub-trigger"]',
        );
        expect(content).not.toBeNull();
        expect(subTrigger).not.toBeNull();

        await act(async () => {
            subTrigger?.focus();
            if (subTrigger) keyDown(subTrigger, "ArrowRight");
            await Bun.sleep(10);
        });

        const subContent = document.querySelector<HTMLElement>(
            '[data-slot="dropdown-menu-sub-content"]',
        );
        expect(subContent).not.toBeNull();
        // Portaled: not nested inside DropdownMenuContent.
        expect(content?.contains(subContent ?? null)).toBe(false);

        const combo = subContent?.querySelector<HTMLButtonElement>('button[role="combobox"]');
        const input = subContent?.querySelector<HTMLInputElement>('input[aria-label="Tools"]');
        const runBtn = subContent?.querySelectorAll<HTMLButtonElement>("button")[1];
        expect(document.activeElement === combo).toBe(true);

        // Tab moves to the Tools input; ArrowLeft inside input does NOT close the submenu.
        await act(async () => {
            if (combo) keyDown(combo, "Tab");
        });
        expect(document.activeElement === input).toBe(true);

        await act(async () => {
            if (input) keyDown(input, "ArrowLeft");
        });
        expect(document.querySelector('[data-slot="dropdown-menu-sub-content"]')).not.toBeNull();

        // Shift+Tab moves back to closed combobox; ArrowLeft exits to SubTrigger.
        await act(async () => {
            if (input) keyDown(input, "Tab", { shiftKey: true });
        });
        expect(document.activeElement === combo).toBe(true);

        await act(async () => {
            if (combo) keyDown(combo, "ArrowLeft");
        });
        expect(document.querySelector('[data-slot="dropdown-menu-sub-content"]')).toBeNull();
        expect(document.activeElement === subTrigger).toBe(true);

        // Reopen, tab to Run button, click Run -> launches and closes the whole menu.
        await act(async () => {
            if (subTrigger) keyDown(subTrigger, "ArrowRight");
            await Bun.sleep(10);
        });
        const reopenedRunBtn = document
            .querySelector('[data-slot="dropdown-menu-sub-content"]')
            ?.querySelectorAll<HTMLButtonElement>("button")[1];
        await act(async () => {
            reopenedRunBtn?.click();
        });
        expect(runs).toEqual(["read"]);
        expect(document.querySelector('[data-slot="dropdown-menu-content"]')).toBeNull();
        expect(runBtn).toBeDefined();
    });

    test("tapping the submenu chevron opens the submenu without running onActivate", async () => {
        let activated = 0;

        await act(async () => {
            root.render(
                <DropdownMenu defaultOpen modal={false}>
                    <DropdownMenuTrigger>Run</DropdownMenuTrigger>
                    <DropdownMenuContent>
                        <DropdownMenuSub>
                            <DropdownMenuSubTrigger onActivate={() => (activated += 1)}>
                                Code Review
                            </DropdownMenuSubTrigger>
                            <DropdownMenuSubContent>
                                <DropdownMenuItem>Codex</DropdownMenuItem>
                            </DropdownMenuSubContent>
                        </DropdownMenuSub>
                    </DropdownMenuContent>
                </DropdownMenu>,
            );
        });

        const chevron = document.querySelector<HTMLElement>('[data-slot="submenu-chevron"]');
        expect(chevron).not.toBeNull();

        await act(async () => {
            chevron?.click();
            await Bun.sleep(10);
        });

        expect(activated).toBe(0);
        expect(document.querySelector('[data-slot="dropdown-menu-sub-content"]')).not.toBeNull();
    });

    test("interactive SubContent transfers focus when a focused picker button swaps to a fallback input", async () => {
        function SwappingPicker({ fallback }: { fallback: boolean }) {
            return (
                <div>
                    {fallback ? (
                        <input id="fallback-input" aria-label="Fallback model" />
                    ) : (
                        <button type="button" id="picker-btn">
                            Default model
                        </button>
                    )}
                    <button type="button">Run</button>
                </div>
            );
        }

        const renderTree = (fallback: boolean) => (
            <DropdownMenu defaultOpen modal={false}>
                <DropdownMenuTrigger>Run</DropdownMenuTrigger>
                <DropdownMenuContent>
                    <DropdownMenuSub>
                        <DropdownMenuSubTrigger>Codex</DropdownMenuSubTrigger>
                        <DropdownMenuSubContent interactive>
                            <SwappingPicker fallback={fallback} />
                        </DropdownMenuSubContent>
                    </DropdownMenuSub>
                </DropdownMenuContent>
            </DropdownMenu>
        );

        await act(async () => {
            root.render(renderTree(false));
        });

        const subTrigger = document.querySelector<HTMLElement>(
            '[data-slot="dropdown-menu-sub-trigger"]',
        );
        await act(async () => {
            subTrigger?.focus();
            if (subTrigger) keyDown(subTrigger, "ArrowRight");
            await Bun.sleep(10);
        });
        expect(document.activeElement?.id).toBe("picker-btn");

        await act(async () => {
            root.render(renderTree(true));
            await Bun.sleep(10);
        });
        expect(document.activeElement?.id).toBe("fallback-input");
    });

    // The sidebar drags the window, and macOS keeps the mouse of whatever lies over such an area.
    test("the menu and its submenu opt out of window dragging", async () => {
        await act(async () => {
            root.render(
                <DropdownMenu open modal={false}>
                    <DropdownMenuTrigger>Open</DropdownMenuTrigger>
                    <DropdownMenuContent>
                        <DropdownMenuSub open>
                            <DropdownMenuSubTrigger>More</DropdownMenuSubTrigger>
                            <DropdownMenuSubContent>
                                <DropdownMenuItem>Item</DropdownMenuItem>
                            </DropdownMenuSubContent>
                        </DropdownMenuSub>
                    </DropdownMenuContent>
                </DropdownMenu>,
            );
        });
        for (const slot of ["dropdown-menu-content", "dropdown-menu-sub-content"]) {
            const surface = document.querySelector(`[data-slot="${slot}"]`);
            expect(surface?.classList.contains("[-webkit-app-region:no-drag]")).toBe(true);
        }
    });
});

// A click on a drag area never reaches the page, so nothing would close on it.
describe("window dragging pauses while a surface that closes on an outside click is open", () => {
    const cases: [string, (open: boolean) => ReactNode][] = [
        [
            "dropdown menu",
            (open) => (
                <DropdownMenu open={open}>
                    <DropdownMenuTrigger>Open</DropdownMenuTrigger>
                    <DropdownMenuContent>
                        <DropdownMenuItem>Item</DropdownMenuItem>
                    </DropdownMenuContent>
                </DropdownMenu>
            ),
        ],
        [
            "popover",
            (open) => (
                <Popover open={open}>
                    <PopoverTrigger>Open</PopoverTrigger>
                    <PopoverContent>Text</PopoverContent>
                </Popover>
            ),
        ],
        [
            "select",
            (open) => (
                <Select open={open}>
                    <SelectTrigger>Open</SelectTrigger>
                    <SelectContent>
                        <SelectItem value="a">A</SelectItem>
                    </SelectContent>
                </Select>
            ),
        ],
    ];
    const covers = () => document.querySelectorAll('body > [data-slot="drag-area-cover"]').length;

    test.each(cases)("%s", async (_name, tree) => {
        await act(async () => root.render(tree(false)));
        expect(covers()).toBe(0);
        await act(async () => root.render(tree(true)));
        expect(covers()).toBe(1);
        await act(async () => root.render(tree(false)));
        expect(covers()).toBe(0);
    });

    test("context menu", async () => {
        await act(async () => {
            root.render(
                <ContextMenu>
                    <ContextMenuTrigger asChild>
                        <div id="row">Row</div>
                    </ContextMenuTrigger>
                    <ContextMenuContent>
                        <ContextMenuItem>Item</ContextMenuItem>
                    </ContextMenuContent>
                </ContextMenu>,
            );
        });
        expect(covers()).toBe(0);
        await act(async () => {
            document
                .querySelector("#row")
                ?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        });
        expect(covers()).toBe(1);
        await act(async () => keyDown(document.activeElement ?? document, "Escape"));
        expect(covers()).toBe(0);
    });
});

describe("ContextMenu primitives", () => {
    test("right-clicking a second row dismisses the first, and data-state on trigger child is preserved", async () => {
        await act(async () => {
            root.render(
                <div>
                    <ContextMenu>
                        <ContextMenuTrigger asChild>
                            <div id="row-a" data-state="open">
                                Row A
                            </div>
                        </ContextMenuTrigger>
                        <ContextMenuContent>
                            <ContextMenuItem>Item A</ContextMenuItem>
                        </ContextMenuContent>
                    </ContextMenu>
                    <ContextMenu>
                        <ContextMenuTrigger asChild>
                            <div id="row-b">Row B</div>
                        </ContextMenuTrigger>
                        <ContextMenuContent>
                            <ContextMenuItem>Item B</ContextMenuItem>
                        </ContextMenuContent>
                    </ContextMenu>
                </div>,
            );
        });

        const rowA = document.getElementById("row-a");
        const rowB = document.getElementById("row-b");
        expect(rowA?.getAttribute("data-state")).toBe("open");

        await act(async () => {
            rowA?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        });
        expect(rowA?.getAttribute("data-state")).toBe("open");
        expect(rowA?.getAttribute("data-context-menu-state")).toBe("open");
        expect(document.body.textContent).toContain("Item A");

        await act(async () => {
            rowB?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        });
        expect(rowA?.getAttribute("data-context-menu-state")).toBe("closed");
        expect(rowB?.getAttribute("data-context-menu-state")).toBe("open");
        expect(document.body.textContent).toContain("Item B");
        expect(document.body.textContent).not.toContain("Item A");
    });

    test("closing ContextMenu via clickable SubTrigger closes only the context menu without firing Escape on sibling overlays", async () => {
        let activated = 0;
        let siblingEscapeCount = 0;
        const onDocKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") siblingEscapeCount += 1;
        };
        document.addEventListener("keydown", onDocKeyDown);

        try {
            await act(async () => {
                root.render(
                    <ContextMenu>
                        <ContextMenuTrigger asChild>
                            <button type="button" id="ctx-row">
                                Task Row
                            </button>
                        </ContextMenuTrigger>
                        <ContextMenuContent>
                            <ContextMenuSub>
                                <ContextMenuSubTrigger onActivate={() => (activated += 1)}>
                                    Code Review
                                </ContextMenuSubTrigger>
                                <ContextMenuSubContent interactive>
                                    <PanelControls onRun={() => {}} />
                                </ContextMenuSubContent>
                            </ContextMenuSub>
                        </ContextMenuContent>
                    </ContextMenu>,
                );
            });

            const row = document.getElementById("ctx-row");
            await act(async () => {
                row?.dispatchEvent(
                    new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
                );
            });

            const subTrigger = document.querySelector<HTMLElement>(
                '[data-slot="context-menu-sub-trigger"]',
            );
            await act(async () => {
                subTrigger?.click();
            });

            expect(activated).toBe(1);
            expect(siblingEscapeCount).toBe(0);
            expect(document.querySelector('[data-slot="context-menu-content"]')).toBeNull();
        } finally {
            document.removeEventListener("keydown", onDocKeyDown);
        }
    });

    test("Escape on ContextMenu restores focus to the invoker element", async () => {
        await act(async () => {
            root.render(
                <ContextMenu>
                    <ContextMenuTrigger asChild>
                        <button type="button" id="focus-row">
                            Focus Row
                        </button>
                    </ContextMenuTrigger>
                    <ContextMenuContent>
                        <ContextMenuItem>Action</ContextMenuItem>
                    </ContextMenuContent>
                </ContextMenu>,
            );
        });

        const row = document.getElementById("focus-row");
        await act(async () => {
            row?.focus();
            row?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
            await Bun.sleep(10);
        });

        await act(async () => {
            keyDown(document, "Escape");
        });
        await act(async () => {
            await Bun.sleep(10);
        });

        expect(document.querySelector('[data-slot="context-menu-content"]')).toBeNull();
        expect(document.activeElement?.id).toBe("focus-row");
    });

    test("selecting a ContextMenu item via Enter restores focus to the invoker row", async () => {
        let selected = 0;

        await act(async () => {
            root.render(
                <ContextMenu>
                    <ContextMenuTrigger asChild>
                        <button type="button" id="select-row">
                            Select Row
                        </button>
                    </ContextMenuTrigger>
                    <ContextMenuContent>
                        <ContextMenuItem onSelect={() => (selected += 1)}>Pin task</ContextMenuItem>
                    </ContextMenuContent>
                </ContextMenu>,
            );
        });

        const row = document.getElementById("select-row");
        await act(async () => {
            row?.focus();
            row?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
            await Bun.sleep(10);
        });

        const item = document.querySelector<HTMLElement>('[role="menuitem"]');
        await act(async () => {
            item?.focus();
            if (item) keyDown(item, "Enter");
        });
        await act(async () => {
            await Bun.sleep(10);
        });

        expect(selected).toBe(1);
        expect(document.querySelector('[data-slot="context-menu-content"]')).toBeNull();
        expect(document.activeElement?.id).toBe("select-row");
    });
});
