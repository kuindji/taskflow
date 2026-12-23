/**
 * Closed chats being restored whose tab has not come yet. A session being created
 * holds off its owner's new tabs; these are known, so they come all the same.
 */
export const restoringChats = new Set<string>();
