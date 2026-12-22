import { beforeEach, describe, expect, it } from "bun:test";
import { useUIStore } from "./ui-store";

describe("wiki panel toggle", () => {
    beforeEach(() => {
        useUIStore.setState({
            fileExplorerOpen: false,
            searchPanelOpen: false,
            wikiPanelOpen: false,
            chatsPanelOpen: false,
        });
    });

    it("opens the wiki panel and closes its siblings", () => {
        useUIStore.setState({ fileExplorerOpen: true });
        useUIStore.getState().toggleWikiPanel();
        expect(useUIStore.getState().wikiPanelOpen).toBe(true);
        expect(useUIStore.getState().fileExplorerOpen).toBe(false);
    });

    it("closes the wiki panel when opening the file explorer", () => {
        useUIStore.getState().toggleWikiPanel();
        useUIStore.getState().toggleFileExplorer();
        expect(useUIStore.getState().wikiPanelOpen).toBe(false);
        expect(useUIStore.getState().fileExplorerOpen).toBe(true);
    });

    it("closes the wiki panel when opening search", () => {
        useUIStore.getState().toggleWikiPanel();
        useUIStore.getState().toggleSearchPanel();
        expect(useUIStore.getState().wikiPanelOpen).toBe(false);
        expect(useUIStore.getState().searchPanelOpen).toBe(true);
    });

    it("toggles itself off", () => {
        useUIStore.getState().toggleWikiPanel();
        useUIStore.getState().toggleWikiPanel();
        expect(useUIStore.getState().wikiPanelOpen).toBe(false);
    });
});

describe("the side panels", () => {
    const panels = {
        fileExplorerOpen: "toggleFileExplorer",
        searchPanelOpen: "toggleSearchPanel",
        wikiPanelOpen: "toggleWikiPanel",
        chatsPanelOpen: "toggleChatsPanel",
    } as const;
    const names = Object.keys(panels) as (keyof typeof panels)[];
    const openPanels = () => names.filter((name) => useUIStore.getState()[name]);

    it.each(names)("%s is the only one open once toggled, and closes itself", (name) => {
        for (const other of names) {
            useUIStore.setState(Object.fromEntries(names.map((n) => [n, n === other])));
            if (other !== name) useUIStore.getState()[panels[name]]();
            expect(openPanels()).toEqual([name]);
        }
        useUIStore.getState()[panels[name]]();
        expect(openPanels()).toEqual([]);
    });
});
