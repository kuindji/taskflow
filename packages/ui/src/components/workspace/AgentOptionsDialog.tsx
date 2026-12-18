import type { AgentLaunchOptions, AgentType, SessionMode } from "@taskflow/shared";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AgentOptionsPanel } from "./AgentOptionsPanel";

interface AgentOptionsDialogProps {
    open: boolean;
    /** The machine that will run the agent. */
    backendId?: string;
    projectId?: string;
    title: string;
    agentType: AgentType | null;
    onOpenChange: (open: boolean) => void;
    onRun: (agentType: AgentType, options: AgentLaunchOptions, mode?: SessionMode) => void;
}

function AgentOptionsDialog({
    open,
    backendId,
    projectId,
    title,
    agentType,
    onOpenChange,
    onRun,
}: AgentOptionsDialogProps) {
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="flex max-h-[calc(100vh-2rem)] flex-col overflow-y-auto sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                </DialogHeader>
                {agentType && (
                    <AgentOptionsPanel
                        key={agentType}
                        backendId={backendId}
                        projectId={projectId}
                        agentType={agentType}
                        showSessionMode
                        onRun={(options, mode) => {
                            onRun(agentType, options, mode);
                            onOpenChange(false);
                        }}
                    />
                )}
            </DialogContent>
        </Dialog>
    );
}

export { AgentOptionsDialog };
