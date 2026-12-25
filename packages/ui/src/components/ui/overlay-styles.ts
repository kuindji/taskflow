/** Class strings shared by every floating surface, so they can't drift apart. */

/** Drifts in from the trigger's side. A select opened over its field has no side: it only fades. */
const slideFromTrigger =
    "motion-safe:data-[side=bottom]:slide-in-from-top-[3px] motion-safe:data-[side=left]:slide-in-from-right-[3px] motion-safe:data-[side=right]:slide-in-from-left-[3px] motion-safe:data-[side=top]:slide-in-from-bottom-[3px]";

/**
 * The sidebar and the toolbars drag the window. Over them, macOS keeps the mouse to itself unless
 * a surface opts out: it would be visible, but nothing in it could be hovered or clicked.
 */
const overDragArea = "[-webkit-app-region:no-drag]";

export const floatingSurface = `${overDragArea} bg-card text-card-foreground border-foreground/11 overlay-shadow z-50 rounded-lg border`;

// Opening only: closing is a fading copy (`lib/exit-ghost.ts`). The animation is tied to the open
// state because Radix keeps a closed surface mounted if it sees its animation change.
export const floatingMotion = `data-[state=open]:animate-in fade-in-0 duration-130 ease-quiet ${slideFromTrigger}`;

export const submenuMotion = `data-[state=open]:animate-in fade-in-0 duration-110 ease-quiet ${slideFromTrigger}`;

export const menuItem =
    "group relative flex cursor-default items-center gap-2 rounded-[5px] px-2 py-[5px] text-xs outline-hidden select-none focus:bg-foreground/8 data-[inset]:pl-8 data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-[13px] [&_svg:not([class*='text-'])]:text-ansi-comment focus:[&_svg:not([class*='text-'])]:text-foreground data-[variant=destructive]:text-destructive-text data-[variant=destructive]:focus:bg-destructive/14 data-[variant=destructive]:*:[svg]:text-destructive-text!";

/** Stays highlighted while the pointer or focus is in its submenu, hints included. */
export const menuSubTrigger = `${menuItem} data-[state=open]:bg-foreground/8 data-[state=open]:[&_.text-ansi-comment]:text-foreground`;

export const menuLabel = "text-ansi-comment px-2 py-[5px] text-xs font-medium data-inset:pl-8";

export const menuSeparator = "bg-foreground/11 mx-2 my-1 h-px";

/**
 * A hand-made row in a popover list. Muted text is only readable on the plain surface, so it
 * takes the full colour while the row is highlighted. The ring tells focus from selection.
 */
export const popoverRow =
    "hover:bg-foreground/8 focus-visible:bg-foreground/8 focus-visible:ring-foreground focus-visible:ring-1 focus-visible:ring-inset hover:[&_.text-ansi-comment]:text-foreground focus-visible:[&_.text-ansi-comment]:text-foreground flex w-full cursor-default items-center rounded-[5px] px-2 py-[5px] text-left text-xs outline-hidden";

export const popoverRowSelected = "bg-foreground/8 [&_.text-ansi-comment]:text-foreground";

export const tooltipSurface =
    "bg-foreground text-background animate-in fade-in-0 max-w-[300px] rounded-md px-3 py-1.5 text-[11px] leading-4 text-balance duration-130";

export const dialogBackdrop =
    "data-[state=open]:animate-in fade-in-0 ease-quiet fixed inset-0 z-50 bg-black/30 duration-160 dark:bg-black/37";

const dialogBase = `${overDragArea} bg-card text-card-foreground border-foreground/11 dialog-shadow data-[state=open]:animate-in fade-in-0 motion-safe:slide-in-from-bottom-[5px] ease-quiet z-50 grid w-full max-w-[calc(100%-2rem)] grid-cols-[minmax(0,1fr)] rounded-[10px] border duration-180 outline-none`;

/** Every dialog and alert: the size of its text and controls comes from `dialog-size`. */
export const dialogSurface = `${dialogBase} dialog-size gap-4 p-5 sm:max-w-120`;

/** The big panels (Settings, Flows...) and the command palette, which are as dense as menus. */
export const compactDialogSurface = `${dialogBase} gap-3 p-4 sm:max-w-lg`;

export const dialogTitle = "text-[15px] leading-[22px] font-semibold";

export const compactDialogTitle = "text-[13px] leading-[18px] font-semibold";

export const dialogDescription = "text-ansi-comment text-xs";
