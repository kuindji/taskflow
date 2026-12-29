/** What a side panel says when it has no list to show. */
export function PanelNote({ children }: { children: React.ReactNode }) {
    return <div className="text-muted-foreground p-3 text-[13px]">{children}</div>;
}
