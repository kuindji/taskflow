import { useCallback, useEffect, useMemo, useState } from "react";
import { fileMediaMimeType, type FileNode } from "@taskflow/shared";
import { galleryAt, localMediaItem, MediaLightbox } from "@taskflow/session-ui";
import ignore from "ignore";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { changeTargetId } from "@/stores/diff-store";
import { useFileStore } from "@/stores/file-store";
import { useUIStore } from "@/stores/ui-store";
import { openFileInApp } from "@/lib/open-file";
import { rawFileUrl } from "@/lib/backend-url";
import { useOverlayRef } from "@/lib/overlay-registry";
import { findParent } from "@/lib/tree-walker";
import { useActiveWorkspace } from "@/hooks/useActiveWorkspace";
import { useWorkspaceBackend } from "@/hooks/useWorkspaceBackend";
import { Button } from "@/components/ui/button";
import { Toolbar } from "@/components/ui/toolbar";
import useIsElectron from "@/hooks/useIsElectron";
import { FileTree } from "./FileTree";
import { MoveFileDialog } from "./MoveFileDialog";
import { useFileExplorerNavigation } from "./hooks/useFileExplorerNavigation";

function previewImage(backendId: string, path: string) {
    const mime = fileMediaMimeType(path);
    if (!mime?.startsWith("image/")) return null;
    const url = rawFileUrl(backendId, path);
    // This URL can carry a machine token. Never offer it as an external link.
    return url ? localMediaItem(url, path.split(/[\\/]/).at(-1) ?? path, mime) : null;
}

function FileExplorer() {
    useFileExplorerNavigation();
    const tree = useFileStore((s) => s.tree);
    const treePath = useFileStore((s) => s.treePath);
    const gitignorePatterns = useFileStore((s) => s.gitignorePatterns);
    const gitStatus = useFileStore((s) => s.gitStatus);
    const gitStatusPath = useFileStore((s) => s.gitStatusPath);
    const fetchTree = useFileStore((s) => s.fetchTree);
    const fetchGitStatus = useFileStore((s) => s.fetchGitStatus);
    const watchPath = useFileStore((s) => s.watchPath);
    const unwatchPath = useFileStore((s) => s.unwatchPath);
    const clearExplorerState = useFileStore((s) => s.clearExplorerState);
    const workspace = useActiveWorkspace();
    const backendId = useWorkspaceBackend();
    const toggleFileExplorer = useUIStore((s) => s.toggleFileExplorer);
    const workingDir = workspace.workingDir;
    const watchTargetId = changeTargetId(workspace.task, workspace.project);
    const isElectron = useIsElectron();

    useEffect(() => {
        if (!workingDir || !backendId) {
            clearExplorerState();
            return;
        }

        void fetchTree(backendId, workingDir).catch(console.error);
        void fetchGitStatus(backendId, workingDir).catch(console.error);
        watchPath(backendId, workingDir, watchTargetId);

        return () => unwatchPath(backendId, workingDir);
    }, [
        workingDir,
        backendId,
        watchTargetId,
        clearExplorerState,
        fetchTree,
        fetchGitStatus,
        watchPath,
        unwatchPath,
    ]);

    const gitFiles = useMemo(() => {
        const map = new Map<string, string>();
        if (!workingDir || gitStatusPath !== workingDir) return map;
        // Staged first, then unstaged overwrites — unstaged reflects working tree
        gitStatus?.stagedFiles.forEach((f) => {
            const absolutePath =
                f.absolutePath ?? (workingDir ? `${workingDir}/${f.path}` : f.path);
            map.set(absolutePath, f.status);
        });
        gitStatus?.unstagedFiles.forEach((f) => {
            const absolutePath =
                f.absolutePath ?? (workingDir ? `${workingDir}/${f.path}` : f.path);
            map.set(absolutePath, f.status);
        });
        return map;
    }, [gitStatus, gitStatusPath, workingDir]);

    const ignoredFiles = useMemo(() => {
        if (!workingDir || !tree || treePath !== workingDir || gitignorePatterns.length === 0) {
            return new Set<string>();
        }

        const ig = ignore().add(gitignorePatterns);
        const result = new Set<string>();
        const prefix = workingDir + "/";

        function walk(node: FileNode) {
            if (node.path !== workingDir) {
                const relative = node.path.startsWith(prefix)
                    ? node.path.slice(prefix.length)
                    : null;
                if (relative && ig.ignores(relative)) {
                    result.add(node.path);
                    return; // children of ignored dirs are implicitly ignored
                }
            }
            if (node.children) {
                for (const child of node.children) {
                    walk(child);
                }
            }
        }

        walk(tree);
        return result;
    }, [workingDir, tree, treePath, gitignorePatterns]);

    const taskId = workspace.task?.id;
    const projectId = workspace.project?.id;
    const workspaceKey = workspace.workspaceKey;
    const [gallery, setGallery] = useState<ReturnType<typeof galleryAt> | null>(null);
    const overlayRef = useOverlayRef<HTMLDivElement>();
    useEffect(() => setGallery(null), [backendId, workspaceKey]);

    const handleFileClick = useCallback(
        (path: string) => {
            if (!backendId || !tree) return;
            const image = previewImage(backendId, path);
            if (image) {
                // Keep the order stable if the file watcher refreshes the folder.
                const siblings = findParent(tree, path)?.children ?? [];
                const images = siblings.flatMap((node) =>
                    node.type === "file" ? (previewImage(backendId, node.path) ?? []) : [],
                );
                setGallery(galleryAt(images, image));
                return;
            }
            const owner = taskId ? { taskId } : projectId ? { projectId } : undefined;
            void openFileInApp(path, workspaceKey, owner);
        },
        [taskId, projectId, workspaceKey, backendId, tree],
    );

    const setOnOpenFile = useFileStore((s) => s.setOnOpenFile);
    const pendingMove = useFileStore((s) => s.pendingMove);
    const clearPendingMove = useFileStore((s) => s.clearPendingMove);
    const setPendingMove = useFileStore((s) => s.setPendingMove);
    const setDragOverPath = useFileStore((s) => s.setDragOverPath);

    useEffect(() => {
        setOnOpenFile(handleFileClick);
        return () => setOnOpenFile(null);
    }, [handleFileClick, setOnOpenFile]);

    const handleRootDragOver = useCallback(
        (e: React.DragEvent) => {
            if (!workingDir) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            setDragOverPath(workingDir);
        },
        [workingDir, setDragOverPath],
    );

    const handleRootDrop = useCallback(
        (e: React.DragEvent) => {
            e.preventDefault();
            setDragOverPath(null);
            if (!workingDir) return;
            const sourcePath = e.dataTransfer.getData("application/x-taskflow-path");
            if (!sourcePath) return;
            const sourceParent = sourcePath.slice(0, sourcePath.lastIndexOf("/"));
            if (sourceParent === workingDir) return;
            if (sourcePath === workingDir) return;
            setPendingMove({ sourcePath, destinationDir: workingDir });
        },
        [workingDir, setDragOverPath, setPendingMove],
    );

    const handleRootDragLeave = useCallback(
        (e: React.DragEvent) => {
            const related = e.relatedTarget as Node | null;
            if (related && (e.currentTarget as Node).contains(related)) return;
            setDragOverPath(null);
        },
        [setDragOverPath],
    );

    return (
        <div className="flex h-full flex-col">
            <Toolbar className={`gap-2 ${isElectron ? "[-webkit-app-region:drag]" : ""}`}>
                <span className="text-muted-foreground ml-2 flex h-6 items-center text-xs font-medium">
                    Files
                </span>
                <div className="flex-1" />
                <Button
                    variant="ghost"
                    size="icon-xs"
                    onClick={toggleFileExplorer}
                    aria-label="Hide file explorer"
                    tooltip="Hide file explorer"
                    tooltipSide="bottom"
                    className="[-webkit-app-region:no-drag]">
                    <PenIcon name="close" className="h-3 w-3" />
                </Button>
            </Toolbar>
            <div
                className="flex-1 overflow-x-auto overflow-y-auto py-1"
                onDragOver={handleRootDragOver}
                onDrop={handleRootDrop}
                onDragLeave={handleRootDragLeave}>
                {tree && treePath === workingDir ? (
                    <div className="w-max min-w-full">
                        <FileTree
                            node={tree}
                            gitFiles={gitFiles}
                            ignoredFiles={ignoredFiles}
                            onFileClick={handleFileClick}
                            rootPath={workingDir ?? ""}
                        />
                    </div>
                ) : (
                    <div className="text-muted-foreground p-2 text-sm">
                        {workingDir ? "Loading..." : "Select a task or project"}
                    </div>
                )}
            </div>
            {gallery && (
                <MediaLightbox ref={overlayRef} {...gallery} onClose={() => setGallery(null)} />
            )}
            {pendingMove && (
                <MoveFileDialog
                    open={true}
                    onOpenChange={(open) => {
                        if (!open) clearPendingMove();
                    }}
                    sourcePath={pendingMove.sourcePath}
                    destinationDir={pendingMove.destinationDir}
                />
            )}
        </div>
    );
}

export { FileExplorer };
