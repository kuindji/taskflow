import { PenIcon } from "@/components/pen-icons/PenIcon";
import { Button } from "@/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuShortcut,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useTaskCreationStore } from "@/stores/task-creation-store";

/** The sidebar's "+": what can be started from either of its views. */
export function NewItemMenu({
    onNewChat,
    onNewProject,
}: {
    onNewChat: () => void;
    onNewProject: () => void;
}) {
    const requestNewTask = useTaskCreationStore((s) => s.requestNewTask);
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label="New"
                    tooltip="New chat, task or project"
                    tooltipSide="bottom"
                    className="[-webkit-app-region:no-drag]">
                    <PenIcon name="plus" className="size-3.5" />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={onNewChat}>
                    <PenIcon name="chats" className="h-4 w-4" />
                    New chat
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => requestNewTask()}>
                    <PenIcon name="file-plus" className="h-4 w-4" />
                    New task
                    <DropdownMenuShortcut>⌘N</DropdownMenuShortcut>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={onNewProject}>
                    <PenIcon name="folder-plus" className="h-4 w-4" />
                    New project
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
