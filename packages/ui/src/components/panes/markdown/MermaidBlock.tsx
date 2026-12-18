import { useEffect, useId, useRef, useState } from "react";
import { isLightColor } from "@taskflow/shared";
import { useThemeStore } from "@/stores/theme-store";

interface MermaidBlockProps {
    code: string;
}

type MermaidTheme = "default" | "dark";

let mermaidModule: Promise<typeof import("mermaid").default> | null = null;
let initializedTheme: MermaidTheme | null = null;

/**
 * Load mermaid on first use only. The library is large and most pages contain
 * no diagrams, so it must never sit in the main chunk.
 */
async function loadMermaid(theme: MermaidTheme): Promise<typeof import("mermaid").default> {
    mermaidModule ??= import("mermaid").then((module) => module.default);
    const mermaid = await mermaidModule;
    if (initializedTheme !== theme) {
        mermaid.initialize({
            startOnLoad: false,
            theme,
            securityLevel: "strict",
        });
        initializedTheme = theme;
    }
    return mermaid;
}

function MermaidBlock({ code }: MermaidBlockProps) {
    const reactId = useId();
    const isLight = useThemeStore((s) => isLightColor(s.resolved.css["--background"]));
    const mermaidTheme: MermaidTheme = isLight ? "default" : "dark";
    const [svg, setSvg] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const renderIdRef = useRef(0);

    useEffect(() => {
        const renderId = ++renderIdRef.current;
        setError(null);
        void loadMermaid(mermaidTheme)
            .then((mermaid) =>
                mermaid.render(`mermaid-${reactId.replace(/[^a-zA-Z0-9]/g, "")}-${renderId}`, code),
            )
            .then(({ svg: rendered }) => {
                if (renderId !== renderIdRef.current) return;
                setSvg(rendered);
            })
            .catch((err: unknown) => {
                if (renderId !== renderIdRef.current) return;
                setError(err instanceof Error ? err.message : "Failed to render diagram");
            });
    }, [code, mermaidTheme, reactId]);

    if (error !== null) {
        return (
            <pre className="border-destructive/40 text-destructive markdown-fullbleed overflow-x-auto rounded-md border p-3 text-xs">
                {error}
                {"\n\n"}
                {code}
            </pre>
        );
    }

    if (svg === null) {
        return <div className="text-muted-foreground p-3 text-xs">Rendering diagram…</div>;
    }

    // mermaid renders trusted-by-construction SVG from the document's own text
    // with securityLevel "strict" (no click handlers, HTML labels escaped).
    return (
        <div
            className="markdown-fullbleed my-4 flex justify-center"
            dangerouslySetInnerHTML={{ __html: svg }}
        />
    );
}

export { MermaidBlock };
