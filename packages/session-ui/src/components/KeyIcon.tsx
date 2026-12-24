import type { ReactNode } from "react";

export function StrokeIcon({ className, children }: { className: string; children: ReactNode }) {
    return (
        <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={className}>
            {children}
        </svg>
    );
}

export function KeyIcon({ className }: { className: string }) {
    return (
        <StrokeIcon className={className}>
            <circle cx="7.5" cy="15.5" r="4.5" />
            <path d="M10.7 12.3 20 3M16 7l3 3" />
        </StrokeIcon>
    );
}
