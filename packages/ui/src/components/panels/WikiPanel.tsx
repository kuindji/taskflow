import { useCallback, useEffect, useMemo, useState } from "react";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import type { ObsidianState, WikiTreeNode } from "@taskflow/shared";
import { Toolbar } from "@/components/ui/toolbar";
import { Button } from "@/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useUIStore } from "@/stores/ui-store";
import { useWikiStore } from "@/stores/wiki-store";
import { useFileStore } from "@/stores/file-store";
import { useWikiRoot } from "@/hooks/useWikiRoot";
import { useActiveWorkspace } from "@/hooks/useActiveWorkspace";
import { useWorkspaceBackend } from "@/hooks/useWorkspaceBackend";
import { LOCAL_ONLY_SUFFIX, useLocalOnlyHint } from "@/hooks/useIsLocalBackend";
import useIsElectron from "@/hooks/useIsElectron";
import { openFileInApp } from "@/lib/open-file";
import { fetchObsidianState, openInObsidian } from "@/lib/wiki/open-in-obsidian";
import { CreateFileDialog } from "./CreateFileDialog";
import { WikiTree } from "./WikiTree";
import { WikiHealth } from "./WikiHealth";

const NOT_A_VAULT_HINT = "Not an Obsidian vault. In Obsidian: Open folder as vault.";

/** Keep only pages whose id matches the filter, and the folders containing them. */
function filterTree(nodes: WikiTreeNode[], query: string, prefix = ""): WikiTreeNode[] {
    const needle = query.toLowerCase();
    const out: WikiTreeNode[] = [];
    for (const node of nodes) {
        if (node.type === "folder") {
            const children = filterTree(node.children ?? [], query, `${prefix}${node.name}/`);
            const selfMatches =
                node.id !== undefined && `${prefix}${node.name}`.toLowerCase().includes(needle);
            if (children.length > 0 || selfMatches) out.push({ ...node, children });
            continue;
        }
        if (`${prefix}${node.name}`.toLowerCase().includes(needle)) out.push(node);
    }
    return out;
}

function WikiPanel() {
    const [query, setQuery] = useState("");
    const toggleWikiPanel = useUIStore((s) => s.toggleWikiPanel);
    const workspace = useActiveWorkspace();
    const root = useWikiRoot();
    const isElectron = useIsElectron();
    const backendId = useWorkspaceBackend();
    const localOnlyHint = useLocalOnlyHint(backendId);
    const index = useWikiStore((s) =>
        backendId && root ? s.indexByBackend[backendId]?.[root] : undefined,
    );
    const error = useWikiStore((s) =>
        backendId && root ? s.errorByBackend[backendId]?.[root] : undefined,
    );
    const fetchIndex = useWikiStore((s) => s.fetchIndex);
    const [obsidian, setObsidian] = useState<ObsidianState | null>(null);
    const [newPageOpen, setNewPageOpen] = useState(false);

    useEffect(() => {
        if (backendId && root) void fetchIndex(backendId, root);
    }, [backendId, fetchIndex, root]);

    const tree = useMemo(
        () => (query.trim() === "" ? (index?.tree ?? []) : filterTree(index?.tree ?? [], query)),
        [index, query],
    );

    // The registry read hits the disk, so it happens when the menu opens rather
    // than on every render. Obsidian opens on this machine, so a remote wiki
    // does not ask.
    const handleMenuOpenChange = useCallback(
        (open: boolean) => {
            if (!open || root === null || !backendId || localOnlyHint) return;
            void fetchObsidianState(backendId, root).then(setObsidian, () => setObsidian(null));
        },
        [backendId, localOnlyHint, root],
    );

    const handleOpen = useCallback(
        (pageId: string) => {
            if (!root) return;
            const page = index?.pages.find((entry) => entry.id === pageId);
            if (!page) return;
            void openFileInApp(`${root}/${page.path}`, workspace.workspaceKey);
        },
        [index, root, workspace.workspaceKey],
    );

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <Toolbar className={`gap-2 ${isElectron ? "[-webkit-app-region:drag]" : ""}`}>
                <span className="text-muted-foreground ml-2 flex h-6 items-center text-xs font-medium">
                    Wiki
                </span>
                <div className="flex-1" />
                <div className="flex items-center gap-1">
                    {root !== null && (
                        <DropdownMenu onOpenChange={handleMenuOpenChange}>
                            <DropdownMenuTrigger asChild>
                                <Button
                                    variant="ghost"
                                    size="icon-xs"
                                    aria-label="Wiki actions"
                                    className="[-webkit-app-region:no-drag]">
                                    <PenIcon name="more" className="h-4 w-4" />
                                </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                                {obsidian?.installed === true && !localOnlyHint && (
                                    <DropdownMenuItem
                                        disabled={obsidian.vault !== "registered"}
                                        title={
                                            obsidian.vault === "registered"
                                                ? undefined
                                                : NOT_A_VAULT_HINT
                                        }
                                        onSelect={() => openInObsidian(root)}>
                                        <PenIcon name="external-link" className="h-4 w-4" />
                                        Open in Obsidian
                                    </DropdownMenuItem>
                                )}
                                <DropdownMenuItem
                                    disabled={!backendId || localOnlyHint !== null}
                                    title={localOnlyHint ?? undefined}
                                    onSelect={() => {
                                        if (!backendId) return;
                                        void useFileStore
                                            .getState()
                                            .revealInFinder(backendId, root);
                                    }}>
                                    <PenIcon name="folder-open" className="h-4 w-4" />
                                    Reveal in Finder
                                    {localOnlyHint ? LOCAL_ONLY_SUFFIX : ""}
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem onSelect={() => setNewPageOpen(true)}>
                                    <PenIcon name="file-plus" className="h-4 w-4" />
                                    New page
                                </DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    )}
                    <Button
                        variant="ghost"
                        size="icon-xs"
                        onClick={toggleWikiPanel}
                        aria-label="Hide wiki panel"
                        tooltip="Hide wiki panel"
                        tooltipSide="bottom"
                        className="[-webkit-app-region:no-drag]">
                        <PenIcon name="close" className="h-3 w-3" />
                    </Button>
                </div>
            </Toolbar>

            {root !== null && (
                <CreateFileDialog
                    open={newPageOpen}
                    onOpenChange={setNewPageOpen}
                    directoryPath={root}
                    mode="file"
                />
            )}

            {root === null ? (
                <div className="text-muted-foreground p-3 text-[13px]">
                    No wiki for this project. Add a project attribute named{" "}
                    <code className="text-foreground">wiki</code> whose value is the wiki folder,
                    for example <code className="text-foreground">docs/wiki</code>.
                </div>
            ) : error !== undefined ? (
                <div className="text-muted-foreground p-3 text-[13px]">
                    The <code className="text-foreground">wiki</code> attribute points at{" "}
                    <code className="text-foreground">{root}</code>, which could not be read.
                </div>
            ) : index && !index.rootExists ? (
                <div className="text-muted-foreground p-3 text-[13px]">
                    The <code className="text-foreground">wiki</code> attribute points at{" "}
                    <code className="text-foreground">{root}</code>, which is not a folder. Check
                    the attribute value.
                </div>
            ) : index && index.pages.length === 0 ? (
                <div className="text-muted-foreground p-3 text-[13px]">
                    No markdown files under <code className="text-foreground">{root}</code>.
                </div>
            ) : (
                <>
                    <div className="p-2 pb-0">
                        <div className="border-border bg-background flex items-center rounded-md border">
                            <input
                                type="text"
                                value={query}
                                onChange={(event) => setQuery(event.target.value)}
                                placeholder="Filter pages"
                                className="min-w-0 flex-1 bg-transparent px-2 py-1 text-xs outline-none"
                            />
                        </div>
                    </div>
                    <div className="min-h-0 flex-1 overflow-auto p-2">
                        <WikiTree nodes={tree} activePageId={null} onOpen={handleOpen} />
                    </div>
                    {index && <WikiHealth index={index} onOpenPage={handleOpen} />}
                </>
            )}
        </div>
    );
}

export { WikiPanel };
