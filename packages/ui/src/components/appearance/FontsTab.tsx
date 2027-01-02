import { useCallback, useEffect, useState } from "react";
import type { SettingsUpdatePayload } from "@taskflow/shared";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { SettingInput } from "@/components/settings/SettingInput";
import { Button } from "@/components/ui/button";
import { useSettingsStore } from "@/stores/settings-store";
import { FontFamilySelect } from "@/components/settings/FontFamilySelect";

type FontSection = "general" | "terminal" | "editor" | "chat";

const MIN_FONT_SIZE = 8;
const MAX_FONT_SIZE = 32;

const FONT_SECTIONS: { section: FontSection; title: string }[] = [
    { section: "general", title: "Workspace" },
    { section: "terminal", title: "Terminal" },
    { section: "editor", title: "Editor" },
    { section: "chat", title: "Chat" },
];

interface FontRowProps {
    section: FontSection;
    title: string;
    fontFamily: string;
    fontSize: number;
    onUpdate: (update: SettingsUpdatePayload) => void;
}

function FontRow({ section, title, fontFamily, fontSize, onUpdate }: FontRowProps) {
    const [sizeDraft, setSizeDraft] = useState(() => String(fontSize));

    useEffect(() => {
        setSizeDraft(String(fontSize));
    }, [fontSize]);

    const handleFamily = useCallback(
        (family: string) => {
            onUpdate({ [section]: { fontFamily: family } });
        },
        [onUpdate, section],
    );

    const commitSize = useCallback(
        (raw: string) => {
            const parsed = parseInt(raw.trim(), 10);
            if (!Number.isFinite(parsed)) {
                setSizeDraft(String(fontSize));
                return;
            }
            const clamped = Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, parsed));
            setSizeDraft(String(clamped));
            if (clamped !== fontSize) {
                onUpdate({ [section]: { fontSize: clamped } });
            }
        },
        [fontSize, onUpdate, section],
    );

    const handleSizeChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
        setSizeDraft(e.target.value);
    }, []);

    const handleSizeBlur = useCallback(() => {
        commitSize(sizeDraft);
    }, [commitSize, sizeDraft]);

    const handleSizeKeyDown = useCallback(
        (e: React.KeyboardEvent<HTMLInputElement>) => {
            if (e.key === "Enter") {
                commitSize(sizeDraft);
                e.currentTarget.blur();
            } else if (e.key === "Escape") {
                setSizeDraft(String(fontSize));
                e.currentTarget.blur();
            }
        },
        [commitSize, fontSize, sizeDraft],
    );

    return (
        <div className="hover:bg-island-base mx-1 rounded-md px-5 py-2.5 transition-colors">
            <div className="text-muted-foreground mb-2 text-[11px] font-medium tracking-wider uppercase">
                {title}
            </div>
            <div className="flex items-center gap-3">
                <span className="text-secondary-foreground shrink-0 text-[13px] font-medium">
                    Family
                </span>
                <div className="min-w-0 flex-1">
                    <FontFamilySelect value={fontFamily} onChange={handleFamily} />
                </div>
                <SettingInput
                    type="number"
                    min={MIN_FONT_SIZE}
                    max={MAX_FONT_SIZE}
                    value={sizeDraft}
                    onChange={handleSizeChange}
                    onBlur={handleSizeBlur}
                    onKeyDown={handleSizeKeyDown}
                    className="w-[80px] shrink-0"
                />
            </div>
        </div>
    );
}

function FontsTab() {
    const settings = useSettingsStore((s) => s.settings);
    const updateSettings = useSettingsStore((s) => s.updateSettings);

    const handleUpdate = useCallback(
        (update: SettingsUpdatePayload) => {
            void updateSettings(update);
        },
        [updateSettings],
    );

    const handleResetAll = useCallback(() => {
        const reset = { fontFamily: null, fontSize: null };
        void updateSettings({ general: reset, terminal: reset, editor: reset, chat: reset });
    }, [updateSettings]);

    if (!settings) return null;

    return (
        <div className="flex flex-col">
            {FONT_SECTIONS.map(({ section, title }) => (
                <FontRow
                    key={section}
                    section={section}
                    title={title}
                    fontFamily={settings[section].fontFamily}
                    fontSize={settings[section].fontSize}
                    onUpdate={handleUpdate}
                />
            ))}

            <div className="mx-1 mt-1 px-5 py-2">
                <Button
                    variant="ghost"
                    size="sm"
                    onClick={handleResetAll}
                    className="text-ansi-comment">
                    <PenIcon name="reset" className="h-3 w-3" />
                    Reset to defaults
                </Button>
            </div>
        </div>
    );
}

export { FontsTab };
