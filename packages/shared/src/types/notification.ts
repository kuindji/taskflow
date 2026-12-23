export interface Notification {
    id: string;
    /** Empty for a Master chat. */
    projectId: string;
    sessionId: string;
    taskId?: string;
    message: string;
    read: boolean;
    createdAt: string;
}
