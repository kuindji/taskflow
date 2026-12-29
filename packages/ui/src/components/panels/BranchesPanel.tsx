import type { Project } from "@taskflow/shared";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { Button } from "@/components/ui/button";
import { Toolbar } from "@/components/ui/toolbar";
import { useActiveWorkspace } from "@/hooks/useActiveWorkspace";
import { useBranches } from "@/hooks/useBranches";
import useIsElectron from "@/hooks/useIsElectron";
import type { Scoped } from "@/lib/backend-scope";
import { cn } from "@/lib/utils";
import { useBackendStore } from "@/stores/backend-store";
import { useUIStore } from "@/stores/ui-store";
import { PanelNote } from "./PanelNote";

function PanelHeader({ children }: { children?: React.ReactNode }) {
    const toggleBranchesPanel = useUIStore((s) => s.toggleBranchesPanel);
    const isElectron = useIsElectron();
    return (
        <Toolbar className={cn("gap-1", isElectron && "[-webkit-app-region:drag]")}>
            <span className="text-muted-foreground mr-1 ml-2 text-xs font-medium">Branches</span>
            {children ?? <div className="flex-1" />}
            <Button
                variant="ghost"
                size="icon-xs"
                onClick={toggleBranchesPanel}
                aria-label="Hide branches"
                tooltip="Hide branches"
                tooltipSide="bottom"
                className="[-webkit-app-region:no-drag]">
                <PenIcon name="close" className="h-3 w-3" />
            </Button>
        </Toolbar>
    );
}

function BranchList({ project }: { project: Scoped<Project> }) {
    const view = useBranches(project);
    const { status, result, error } = view;
    return (
        <>
            <PanelHeader />
            {status === "loading" && <PanelNote>Loading…</PanelNote>}
            {status === "unsupported" && (
                <PanelNote>Update Taskflow on this machine to see its branches.</PanelNote>
            )}
            {status === "error" && (
                <div className="flex flex-col items-start gap-2 p-3">
                    <p role="alert" className="text-destructive text-[13px] break-words">
                        Branches could not be loaded: {error}
                    </p>
                    <Button size="xs" variant="outline" onClick={view.refresh}>
                        Try again
                    </Button>
                </div>
            )}
            {result && !result.isGitRepo && <PanelNote>Not a git repository.</PanelNote>}
            {result?.isGitRepo && (
                <ul className="min-h-0 flex-1 overflow-auto p-2">
                    {result.branches.map((branch) => (
                        <li key={branch.name} data-branch={branch.name}>
                            {branch.name}
                        </li>
                    ))}
                </ul>
            )}
        </>
    );
}

function BranchesPanel() {
    const { project } = useActiveWorkspace();
    const machineState = useBackendStore(
        (s) => s.machines.find((m) => m.id === project?.backendId)?.state,
    );
    const offline = machineState !== undefined && machineState !== "attached";

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            {project && !offline ? (
                <BranchList key={`${project.backendId}:${project.id}`} project={project} />
            ) : (
                <>
                    <PanelHeader />
                    <PanelNote>
                        {project
                            ? "This machine is offline."
                            : "Select a task or project to see its branches."}
                    </PanelNote>
                </>
            )}
        </div>
    );
}

export { BranchesPanel };
