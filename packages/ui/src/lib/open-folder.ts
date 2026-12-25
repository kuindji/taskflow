import { isLocalBackend } from "@/hooks/useIsLocalBackend";
import { nativePath, relativeTo, type PathFlavour } from "@/lib/path-flavour";
import { useBackendStore } from "@/stores/backend-store";
import { useFileStore } from "@/stores/file-store";
import { useUIStore } from "@/stores/ui-store";

/**
 * A path inside the explorer's tree as its nodes spell it. A Windows backend
 * lists them with forward slashes (`file-watcher.ts` `normalizePath`).
 */
function treeNodePath(treePath: string, relative: string, flavour: PathFlavour): string {
    if (relative === "") return treePath;
    const spell = (path: string) => (flavour === "windows" ? path.replace(/\\/g, "/") : path);
    const root = spell(treePath);
    return `${root.endsWith("/") ? root.slice(0, -1) : root}/${spell(relative)}`;
}

/**
 * Shows a folder in the explorer, or in Finder with `external`. Finder shows this machine's
 * files only: a folder on another machine opens in the explorer.
 */
function openFolder(
    path: string,
    backendId: string | null,
    flavour: PathFlavour,
    external = false,
): void {
    const isLocal = isLocalBackend(useBackendStore.getState().machines, backendId);
    // A moved session's directory can lie outside the explorer's tree,
    // which cannot show it: Finder can, on this machine.
    const { treePath, expandToPathAndLoad } = useFileStore.getState();
    const inTree = treePath !== null ? relativeTo(treePath, path, flavour) : null;
    if (isLocal && (external || inTree === null)) {
        window.taskflow?.showItemInFolder(nativePath(path, flavour));
    } else if (treePath !== null && inTree !== null) {
        void expandToPathAndLoad(treeNodePath(treePath, inTree, flavour));
        const { fileExplorerOpen, toggleFileExplorer } = useUIStore.getState();
        if (!fileExplorerOpen) toggleFileExplorer();
    }
}

export { openFolder };
