import { useMemo } from "react";
import type { ReactNode } from "react";
import type { Notification } from "@taskflow/shared";
import { formatRelativeTime } from "@taskflow/shared";
import { useNotificationStore } from "../../stores/notification-store";
import { useProjectStore } from "../../stores/project-store";
import type { Scoped } from "@/lib/backend-scope";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "../ui/dialog";
import { Button } from "../ui/button";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { useLastValue } from "@/hooks/useLastValue";
import { cn } from "@/lib/utils";

interface NotificationPopoverProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onNavigate: (notification: Scoped<Notification>) => void;
    children: ReactNode;
}

function NotificationPopover({
    open,
    onOpenChange,
    onNavigate,
    children,
}: NotificationPopoverProps) {
    const notifications = useNotificationStore((s) => s.notifications);
    const markAsRead = useNotificationStore((s) => s.markAsRead);
    const deleteNotification = useNotificationStore((s) => s.deleteNotification);
    const deleteAll = useNotificationStore((s) => s.deleteAll);
    const projects = useProjectStore((s) => s.projects);

    const selectedNotificationId = useNotificationStore((s) => s.selectedNotificationId);
    const setSelectedNotificationId = useNotificationStore((s) => s.setSelectedNotificationId);
    const selectedNotification = useMemo(
        () => notifications.find((n) => n.id === selectedNotificationId) ?? null,
        [notifications, selectedNotificationId],
    );
    const shownNotification = useLastValue(selectedNotification);

    const sorted = [...notifications].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );

    function getProjectName({ backendId, projectId }: Scoped<Notification>): string {
        if (!projectId) return "Master Workspace";
        return (
            projects.find((p) => p.backendId === backendId && p.id === projectId)?.name ?? projectId
        );
    }

    function handleItemClick(notification: Scoped<Notification>) {
        if (!notification.read) {
            void markAsRead(notification);
        }
        setSelectedNotificationId(notification.id);
    }

    function handleNavigate(e: React.MouseEvent, notification: Scoped<Notification>) {
        e.stopPropagation();
        if (!notification.read) {
            void markAsRead(notification);
        }
        onNavigate(notification);
        onOpenChange(false);
    }

    function handleDelete(e: React.MouseEvent, notification: Scoped<Notification>) {
        e.stopPropagation();
        void deleteNotification(notification);
    }

    function handleDismissAll() {
        void deleteAll();
    }

    function handleDialogOpenChange(open: boolean) {
        if (!open) setSelectedNotificationId(null);
    }

    function handleDialogNavigate() {
        if (selectedNotification) {
            onNavigate(selectedNotification);
            setSelectedNotificationId(null);
            onOpenChange(false);
        }
    }

    function handleDialogDismiss() {
        if (selectedNotification) {
            void deleteNotification(selectedNotification);
            setSelectedNotificationId(null);
        }
    }

    return (
        <>
            <Popover open={open} onOpenChange={onOpenChange}>
                <PopoverTrigger asChild>{children}</PopoverTrigger>
                <PopoverContent side="right" align="end" sideOffset={8} className="w-80 p-0">
                    <div className="border-border flex items-center justify-between border-b px-3 py-2">
                        <span className="text-sm font-medium">Notifications</span>
                        <Button
                            variant="ghost"
                            size="xs"
                            onClick={handleDismissAll}
                            className="text-ansi-comment [-webkit-app-region:no-drag]">
                            Dismiss all
                        </Button>
                    </div>
                    <div className="max-h-80 overflow-y-auto">
                        {sorted.length === 0 ? (
                            <div className="text-ansi-comment px-3 py-4 text-sm">
                                No notifications
                            </div>
                        ) : (
                            sorted.map((notification) => (
                                <div
                                    key={notification.id}
                                    className="flex w-full items-start gap-2 px-3 py-2 [-webkit-app-region:no-drag]">
                                    <button
                                        type="button"
                                        onClick={() => handleItemClick(notification)}
                                        className="flex min-w-0 flex-1 items-start gap-2 text-left">
                                        <span
                                            className={cn(
                                                "mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full",
                                                notification.read ? "bg-transparent" : "bg-accent",
                                            )}
                                        />
                                        <div className="min-w-0 flex-1">
                                            <p className="text-foreground truncate text-sm">
                                                {notification.message}
                                            </p>
                                            <p className="text-ansi-comment mt-0.5 text-xs">
                                                {getProjectName(notification)} ·{" "}
                                                {formatRelativeTime(notification.createdAt)}
                                            </p>
                                        </div>
                                    </button>
                                    <div className="mt-0.5 flex shrink-0 items-center gap-0.5">
                                        <Button
                                            variant="ghost"
                                            size="icon-2xs"
                                            onClick={(e) => handleNavigate(e, notification)}
                                            aria-label="Go to session"
                                            className="text-ansi-comment [-webkit-app-region:no-drag]">
                                            <PenIcon name="chevron" className="h-3 w-3" />
                                        </Button>
                                        <Button
                                            variant="ghost"
                                            size="icon-2xs"
                                            onClick={(e) => handleDelete(e, notification)}
                                            aria-label="Delete notification"
                                            className="text-ansi-comment [-webkit-app-region:no-drag]">
                                            <PenIcon name="close" className="h-3 w-3" />
                                        </Button>
                                    </div>
                                </div>
                            ))
                        )}
                    </div>
                </PopoverContent>
            </Popover>
            <Dialog open={selectedNotification !== null} onOpenChange={handleDialogOpenChange}>
                <DialogContent className="flex max-h-[80vh] flex-col">
                    <DialogHeader>
                        <DialogTitle>
                            {shownNotification ? getProjectName(shownNotification) : ""}
                        </DialogTitle>
                        <DialogDescription className="sr-only">
                            Notification details
                        </DialogDescription>
                    </DialogHeader>
                    <p className="text-foreground min-h-0 flex-1 overflow-y-auto text-sm whitespace-pre-wrap">
                        {shownNotification?.message}
                    </p>
                    <DialogFooter className="sm:justify-between">
                        <span className="text-ansi-comment text-xs">
                            {shownNotification
                                ? formatRelativeTime(shownNotification.createdAt)
                                : ""}
                        </span>
                        <div className="flex gap-2">
                            <Button variant="secondary" size="sm" onClick={handleDialogDismiss}>
                                Dismiss
                            </Button>
                            <Button size="sm" onClick={handleDialogNavigate}>
                                Go to session
                            </Button>
                        </div>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
}

export default NotificationPopover;
