/**
 * Whether a key press has the form of a cursor report: F3 with a modifier sends `CSI 1;2R`. Such
 * a key is sent as `typed`, or the backend would take it for an automatic reply.
 */
export function isReplyLikeKey(key: string): boolean {
    return key.startsWith("\x1b[") && /^\d+;\d+R$/.test(key.slice(2));
}
