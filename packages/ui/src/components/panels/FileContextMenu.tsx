import { type ReactNode, useState, useCallback, useEffect } from "react";
import {
    ContextMenu,
    ContextMenuTrigger,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
} from "@/components/ui/context-menu";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { fileMediaMimeType, MSG } from "@taskflow/shared";
import type { ShellListResponse } from "@taskflow/shared";
import { useFileStore } from "@/stores/file-store";
import { useSessionStore } from "@/stores/session-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useActiveWorkspace } from "@/hooks/useActiveWorkspace";
import { sendRequest } from "@/lib/connection-registry";
import { useWorkspaceBackend } from "@/hooks/useWorkspaceBackend";
import { LOCAL_ONLY_SUFFIX, useLocalOnlyHint } from "@/hooks/useIsLocalBackend";
import { DEFAULT_TERMINAL_SHELL } from "@taskflow/shared";
import { getShellSessionLabel, resolveTerminalShellPath } from "@/lib/terminal-shells";
import { isMarkdownPath } from "@/lib/open-file-plan";
import { openFileInApp } from "@/lib/open-file";
import { RenameFileDialog } from "./RenameFileDialog";
import { DeleteFileDialog } from "./DeleteFileDialog";
import { CreateFileDialog } from "./CreateFileDialog";

interface FileContextMenuProps {
    children: ReactNode;
    filePath: string;
    isDirectory: boolean;
    rootPath: string;
}

function FileContextMenu({ children, filePath, isDirectory, rootPath }: FileContextMenuProps) {
    const [renameOpen, setRenameOpen] = useState(false);
    const [deleteOpen, setDeleteOpen] = useState(false);
    const [createFileOpen, setCreateFileOpen] = useState(false);
    const [createFolderOpen, setCreateFolderOpen] = useState(false);
    const openExternal = useFileStore((s) => s.openExternal);
    const revealInFinder = useFileStore((s) => s.revealInFinder);
    const setContextMenuPath = useFileStore((s) => s.setContextMenuPath);
    const createSession = useSessionStore((s) => s.createSession);
    // The terminal opens on the workspace's machine, with that machine's shell.
    const backendId = useWorkspaceBackend();
    // Opening externally and revealing happen on the backend's machine's desktop.
    const localOnlyHint = useLocalOnlyHint(backendId);
    const localOnlyLabel = localOnlyHint ? LOCAL_ONLY_SUFFIX : "";
    const configuredShell = useSettingsStore(
        (s) =>
            (backendId ? s.byBackend[backendId] : s.settings)?.terminal.defaultShell ??
            DEFAULT_TERMINAL_SHELL,
    );

    const handleOpenChange = useCallback(
        (open: boolean) => {
            setContextMenuPath(open ? filePath : null);
        },
        [setContextMenuPath, filePath],
    );

    useEffect(() => {
        return () => {
            const store = useFileStore.getState();
            if (store.contextMenuPath === filePath) {
                store.setContextMenuPath(null);
            }
        };
    }, [filePath]);

    const workspace = useActiveWorkspace();

    const isMarkdown = !isDirectory && isMarkdownPath(filePath);
    const isSvg = !isDirectory && fileMediaMimeType(filePath) === "image/svg+xml";

    const handleOpenInEditor = useCallback(() => {
        const workspaceKey = workspace.workspaceKey;
        if (!workspaceKey) return;
        if (isSvg) {
            void openFileInApp(filePath, workspaceKey);
            return;
        }
        const store = useSessionStore.getState();
        const existingTabs = store.tabsByWorkspace[workspaceKey] ?? [];
        const existing = existingTabs.find((t) => t.type === "markdown" && t.filePath === filePath);
        if (existing) {
            store.setTabMode(workspaceKey, existing.id, "edit");
            store.setActiveTab(workspaceKey, existing.id);
            return;
        }
        const label = filePath.split("/").pop() ?? filePath;
        store.addTab(workspaceKey, {
            id: crypto.randomUUID(),
            type: "markdown",
            label,
            filePath,
            mode: "edit",
            history: [filePath],
            historyIndex: 0,
        });
    }, [filePath, isSvg, workspace.workspaceKey]);

    const handleCopyPath = useCallback(() => {
        void navigator.clipboard.writeText(filePath);
    }, [filePath]);

    const handleCopyRelativePath = useCallback(() => {
        const relative = filePath.startsWith(rootPath + "/")
            ? filePath.slice(rootPath.length + 1)
            : filePath;
        void navigator.clipboard.writeText(relative);
    }, [filePath, rootPath]);

    const handleOpenExternal = useCallback(() => {
        if (!backendId || localOnlyHint) return;
        void openExternal(backendId, filePath);
    }, [backendId, filePath, localOnlyHint, openExternal]);

    const handleOpenInTerminal = useCallback(async () => {
        if (!workspace.scope || !backendId) return;
        const res = await sendRequest<ShellListResponse>(backendId, MSG.SHELLS_LIST, {});
        const shell = resolveTerminalShellPath(res.shells, res.systemShellPath, configuredShell);
        if (!shell) return;
        const targetDir = isDirectory ? filePath : filePath.substring(0, filePath.lastIndexOf("/"));
        const owner =
            workspace.scope === "task"
                ? { taskId: workspace.task.id }
                : workspace.scope === "project"
                  ? { projectId: workspace.project.id }
                  : { master: true as const };
        await createSession(
            owner,
            "shell",
            getShellSessionLabel(shell),
            undefined,
            shell,
            undefined,
            undefined,
            targetDir,
        );
    }, [filePath, isDirectory, workspace, backendId, configuredShell, createSession]);

    const handleReveal = useCallback(() => {
        if (!backendId || localOnlyHint) return;
        void revealInFinder(backendId, filePath);
    }, [backendId, filePath, localOnlyHint, revealInFinder]);

    return (
        <>
            <ContextMenu onOpenChange={handleOpenChange}>
                <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
                <ContextMenuContent>
                    {isDirectory && (
                        <>
                            <ContextMenuItem onSelect={() => setCreateFileOpen(true)}>
                                <PenIcon name="file-plus" />
                                New File
                            </ContextMenuItem>
                            <ContextMenuItem onSelect={() => setCreateFolderOpen(true)}>
                                <PenIcon name="folder-plus" />
                                New Folder
                            </ContextMenuItem>
                            <ContextMenuSeparator />
                        </>
                    )}
                    <ContextMenuItem onSelect={() => setRenameOpen(true)}>
                        <PenIcon name="edit" />
                        Rename
                    </ContextMenuItem>
                    <ContextMenuItem variant="destructive" onSelect={() => setDeleteOpen(true)}>
                        <PenIcon name="delete" />
                        Delete
                    </ContextMenuItem>
                    <ContextMenuSeparator />
                    <ContextMenuItem onSelect={handleCopyPath}>
                        <PenIcon name="copy" />
                        Copy Path
                    </ContextMenuItem>
                    <ContextMenuItem onSelect={handleCopyRelativePath}>
                        <PenIcon name="file-text" />
                        Copy Relative Path
                    </ContextMenuItem>
                    <ContextMenuSeparator />
                    {(isMarkdown || isSvg) && (
                        <ContextMenuItem onSelect={handleOpenInEditor}>
                            <PenIcon name="edit" />
                            Open in Editor
                        </ContextMenuItem>
                    )}
                    {!isDirectory && (
                        <ContextMenuItem
                            disabled={localOnlyHint !== null}
                            title={localOnlyHint ?? undefined}
                            onSelect={handleOpenExternal}>
                            <PenIcon name="external-link" />
                            Open in External Editor{localOnlyLabel}
                        </ContextMenuItem>
                    )}
                    <ContextMenuItem
                        disabled={localOnlyHint !== null}
                        title={localOnlyHint ?? undefined}
                        onSelect={handleReveal}>
                        <PenIcon name="folder-open" />
                        Reveal in Finder{localOnlyLabel}
                    </ContextMenuItem>
                    <ContextMenuItem onSelect={handleOpenInTerminal}>
                        <PenIcon name="terminal" />
                        Open in Terminal
                    </ContextMenuItem>
                </ContextMenuContent>
            </ContextMenu>
            <RenameFileDialog
                open={renameOpen}
                onOpenChange={setRenameOpen}
                filePath={filePath}
                isDirectory={isDirectory}
            />
            <DeleteFileDialog
                open={deleteOpen}
                onOpenChange={setDeleteOpen}
                filePath={filePath}
                isDirectory={isDirectory}
            />
            <CreateFileDialog
                open={createFileOpen}
                onOpenChange={setCreateFileOpen}
                directoryPath={filePath}
                mode="file"
            />
            <CreateFileDialog
                open={createFolderOpen}
                onOpenChange={setCreateFolderOpen}
                directoryPath={filePath}
                mode="directory"
            />
        </>
    );
}

export { FileContextMenu };
