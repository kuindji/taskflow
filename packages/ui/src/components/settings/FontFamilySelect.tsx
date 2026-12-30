import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { pickerTrigger } from "@/components/settings/picker-styles";
import { Input } from "@/components/ui/input";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { menuLabel, popoverRow, popoverRowSelected } from "@/components/ui/overlay-styles";
import { BUNDLED_FONT_FAMILIES, primaryFontFamily } from "@/lib/fonts";
import { cn } from "@/lib/utils";

interface FontFamilySelectProps {
    value: string;
    onChange: (family: string) => void;
}

interface FontGroupProps {
    label: string;
    families: readonly string[];
    selected: string;
    onSelect: (family: string) => void;
}

function FontGroup({ label, families, selected, onSelect }: FontGroupProps) {
    if (families.length === 0) return null;
    return (
        <div role="group" aria-label={label}>
            <div className={menuLabel}>{label}</div>
            {families.map((family) => (
                <button
                    key={family}
                    type="button"
                    className={cn(popoverRow, family === selected && popoverRowSelected)}
                    onClick={() => onSelect(family)}>
                    <span className="truncate">{family}</span>
                </button>
            ))}
        </div>
    );
}

function FontFamilySelect({ value, onChange }: FontFamilySelectProps) {
    const [open, setOpen] = useState(false);
    const [fonts, setFonts] = useState<string[] | null>(null);
    const [search, setSearch] = useState("");
    const [apiAvailable, setApiAvailable] = useState(true);
    const [portalContainer, setPortalContainer] = useState<HTMLElement | null>(null);
    const containerRef = useRef<HTMLDivElement>(null);
    const searchRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (!open || fonts !== null) return;
        if (typeof window.queryLocalFonts !== "function") {
            setApiAvailable(false);
            return;
        }
        window
            .queryLocalFonts()
            .then((fontData) => {
                const families = [...new Set(fontData.map((f) => f.family))].sort((a, b) =>
                    a.localeCompare(b),
                );
                // Also how a refused permission can answer.
                if (families.length === 0) setApiAvailable(false);
                else setFonts(families);
            })
            .catch(() => {
                setApiAvailable(false);
            });
    }, [open, fonts]);

    useEffect(() => {
        setPortalContainer(
            containerRef.current?.closest<HTMLElement>("[data-slot='dialog-content']") ?? null,
        );
    }, []);

    const handleOpenChange = useCallback((nextOpen: boolean) => {
        if (nextOpen) {
            setSearch("");
            requestAnimationFrame(() => searchRef.current?.focus());
        }
        setOpen(nextOpen);
    }, []);

    const selected = primaryFontFamily(value);
    const query = search.trim();

    const { bundled, installed } = useMemo(() => {
        const lower = query.toLowerCase();
        const matches = (family: string) => family.toLowerCase().includes(lower);
        return {
            bundled: BUNDLED_FONT_FAMILIES.filter(matches),
            installed: (fonts ?? []).filter(
                (family) => !BUNDLED_FONT_FAMILIES.includes(family) && matches(family),
            ),
        };
    }, [fonts, query]);

    const handleSelect = useCallback(
        (family: string) => {
            onChange(family);
            setOpen(false);
        },
        [onChange],
    );

    // Without the list of installed fonts, a typed name is the only way to pick one.
    const typed = !apiAvailable && query && !bundled.includes(query) ? [query] : [];
    const loading = apiAvailable && fonts === null;
    const nothingFound = !loading && bundled.length + installed.length + typed.length === 0;

    return (
        <div ref={containerRef} className="min-w-0">
            <Popover open={open} onOpenChange={handleOpenChange}>
                <PopoverTrigger asChild>
                    <Button variant="outline" className={pickerTrigger}>
                        <span className="min-w-0 flex-1 truncate text-left">
                            {selected || "Select font..."}
                        </span>
                        <PenIcon name="chevron" turn="down" className="text-ansi-comment" />
                    </Button>
                </PopoverTrigger>
                <PopoverContent
                    container={portalContainer ?? undefined}
                    className="w-[--radix-popover-trigger-width] min-w-72 p-0"
                    align="start">
                    <div className="border-border border-b p-2">
                        <Input
                            ref={searchRef}
                            placeholder={
                                apiAvailable ? "Search fonts..." : "Search or type a font name..."
                            }
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                        />
                    </div>
                    <div className="max-h-60 overflow-y-auto p-1">
                        <FontGroup
                            label="Included with Taskflow"
                            families={bundled}
                            selected={selected}
                            onSelect={handleSelect}
                        />
                        <FontGroup
                            label="On this computer"
                            families={apiAvailable ? installed : typed}
                            selected={selected}
                            onSelect={handleSelect}
                        />
                        {(loading || nothingFound) && (
                            <div className="text-ansi-comment px-2 py-4 text-center text-xs">
                                {loading ? "Loading fonts..." : "No fonts found"}
                            </div>
                        )}
                    </div>
                </PopoverContent>
            </Popover>
        </div>
    );
}

export { FontFamilySelect };
