/**
 * Pure-TS lifecycle hooks for dismissing the media viewer and resetting media action state
 * without pulling native/Expo modules into pure-TS connection or navigation modules.
 */
let dismissViewerHandler: (() => void) | null = null;
let resetActionsHandler: (() => void) | null = null;

export function registerMediaViewerDismiss(handler: () => void): void {
    dismissViewerHandler = handler;
}

export function dismissMediaViewer(): void {
    dismissViewerHandler?.();
}

export function registerMediaActionsReset(handler: () => void): void {
    resetActionsHandler = handler;
}

export function resetMediaActions(): void {
    resetActionsHandler?.();
}
