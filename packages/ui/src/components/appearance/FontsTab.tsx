import { useCallback } from "react";
import type { SettingsUpdatePayload } from "@taskflow/shared";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { SettingInput } from "@/components/settings/SettingInput";
import { Button } from "@/components/ui/button";
import { useSettingsStore } from "@/stores/settings-store";
import { FontFamilySelect } from "@/components/settings/FontFamilySelect";

type FontSection = "general" | "terminal" | "editor" | "chat";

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
    const handleFamily = useCallback(
        (family: string) => {
            onUpdate({ [section]: { fontFamily: family } });
        },
        [onUpdate, section],
    );

    const handleSize = useCallback(
        (e: React.ChangeEvent<HTMLInputElement>) => {
            const size = parseInt(e.target.value, 10);
            if (!isNaN(size) && size > 0) {
                onUpdate({ [section]: { fontSize: size } });
            }
        },
        [onUpdate, section],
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
                    min={8}
                    max={32}
                    value={fontSize}
                    onChange={handleSize}
                    className="h-8 w-[80px] shrink-0 text-sm"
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
                    className="text-muted-foreground hover:text-foreground h-7 gap-1.5 px-2 text-xs">
                    <PenIcon name="reset" className="h-3 w-3" />
                    Reset to defaults
                </Button>
            </div>
        </div>
    );
}

export { FontsTab };
