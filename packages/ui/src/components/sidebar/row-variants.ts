import { cva } from "class-variance-authority";

/** A task's or a chat's row in the sidebar. */
export const sidebarRowVariants = cva(
    "px-2.5 py-1.5 rounded-lg cursor-pointer transition-colors duration-300 hover:bg-[var(--row-hover,color-mix(in_oklab,var(--accent)_5%,transparent))]",
    {
        variants: {
            active: {
                true: "bg-[var(--row-selected,color-mix(in_oklab,var(--accent)_15%,transparent))] hover:bg-[var(--row-selected,color-mix(in_oklab,var(--accent)_15%,transparent))] text-foreground",
                false: "text-secondary-foreground",
            },
        },
        defaultVariants: { active: false },
    },
);
