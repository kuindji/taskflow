import type {
    SdkAssistantMessageItem,
    SdkCommandExecutionItem,
    SdkFileChangeItem,
    SdkFileReadItem,
    SdkFileSearchItem,
    SdkTodoListItem,
    SdkToolCallItem,
    SdkTurnItem,
} from "@taskflow/shared";
import { markdownImageSources } from "../media/media-items";

/** After this long, a pending interrupt offers "Force stop". */
export const FORCE_STOP_AFTER_MS = 10_000;

export type SdkToolItem =
    | SdkCommandExecutionItem
    | SdkFileChangeItem
    | SdkFileReadItem
    | SdkFileSearchItem
    | SdkToolCallItem
    | SdkTodoListItem;

export function isWorkLogKind(kind: SdkTurnItem["kind"] | undefined): boolean {
    return (
        kind === "reasoning" ||
        kind === "command_execution" ||
        kind === "file_change" ||
        kind === "file_read" ||
        kind === "file_search" ||
        kind === "tool_call" ||
        kind === "todo_list"
    );
}

export function isToolItem(item: SdkTurnItem): item is SdkToolItem {
    return (
        item.kind === "command_execution" ||
        item.kind === "file_change" ||
        item.kind === "file_read" ||
        item.kind === "file_search" ||
        item.kind === "tool_call" ||
        item.kind === "todo_list"
    );
}

export function isItemActive(item: SdkTurnItem | undefined): boolean {
    if (!item) return false;
    if (
        item.kind === "reasoning" ||
        item.kind === "assistant_message" ||
        item.kind === "proposed_plan"
    ) {
        return item.streaming;
    }
    if (
        item.kind === "command_execution" ||
        item.kind === "file_change" ||
        item.kind === "file_read" ||
        item.kind === "file_search" ||
        item.kind === "tool_call"
    ) {
        return item.status === "running";
    }
    return false;
}

export function describeWorkItemPreview(item: SdkTurnItem | undefined): string {
    if (!item) return "";
    switch (item.kind) {
        case "reasoning":
            return "Thinking…";
        case "command_execution":
            return item.status === "running" ? "Running command" : "Ran command";
        case "file_change":
            return `${item.operation}: ${item.path}`;
        case "file_read":
            return `Read ${item.path}`;
        case "file_search":
            return `Search ${item.pattern ?? item.query}`;
        case "tool_call":
            return item.inputSummary ? `${item.toolName}: ${item.inputSummary}` : item.toolName;
        case "todo_list":
            return `Tasks (${item.items.length})`;
        default:
            return "";
    }
}

export interface WorkGroupCounts {
    reads: number;
    edits: number;
    commands: number;
    searches: number;
    tools: number;
    todos: number;
}

function countLabel(count: number, one: string, many = `${one}s`): string | null {
    return count === 0 ? null : `${count} ${count === 1 ? one : many}`;
}

/** What a finished work group did, e.g. `["3 reads", "1 command"]`. */
export function workGroupCountLabels(counts: WorkGroupCounts): string[] {
    return [
        countLabel(counts.reads, "read"),
        countLabel(counts.searches, "search", "searches"),
        countLabel(counts.edits, "edit"),
        countLabel(counts.commands, "command"),
        countLabel(counts.tools, "tool"),
        countLabel(counts.todos, "checklist"),
    ].flatMap((label) => label ?? []);
}

export interface WorkGroupSummary {
    /** The group's steps: everything but notes and reasoning, whose text the chat never shows. */
    stepIds: string[];
    /** Folded assistant messages: listed in the opened group, but not steps. */
    noteCount: number;
    active: boolean;
    /** The collapsed group's status line: its live item, else its last step. */
    preview: string;
    counts: WorkGroupCounts;
}

export function summarizeWorkGroup(
    itemIds: readonly string[],
    itemsById: Readonly<Record<string, SdkTurnItem | undefined>>,
): WorkGroupSummary {
    const stepIds: string[] = [];
    const counts: WorkGroupCounts = {
        reads: 0,
        edits: 0,
        commands: 0,
        searches: 0,
        tools: 0,
        todos: 0,
    };
    let noteCount = 0;
    let activeItem: SdkTurnItem | undefined;
    for (const id of itemIds) {
        const item = itemsById[id];
        if (!item) continue;
        if (item.kind === "assistant_message") {
            noteCount += 1;
            continue;
        }
        if (isItemActive(item)) activeItem = item;
        if (item.kind !== "reasoning") {
            stepIds.push(id);
            switch (item.kind) {
                case "file_read":
                    counts.reads += 1;
                    break;
                case "file_change":
                    counts.edits += 1;
                    break;
                case "command_execution":
                    counts.commands += 1;
                    break;
                case "file_search":
                    counts.searches += 1;
                    break;
                case "tool_call":
                    counts.tools += 1;
                    break;
                case "todo_list":
                    counts.todos += 1;
                    break;
            }
        }
    }
    const lastStep = itemsById[stepIds[stepIds.length - 1] ?? ""];
    return {
        stepIds,
        noteCount,
        active: activeItem !== undefined,
        preview: describeWorkItemPreview(activeItem ?? lastStep),
        counts,
    };
}

export type TimelineSegment =
    | { type: "item"; itemId: string }
    | {
          type: "work_group";
          groupKey: string;
          itemIds: string[];
          hasFollowingAssistant: boolean;
          isTrailing: boolean;
      };

const NO_NOTES: ReadonlySet<string> = new Set();

/** `foldedNoteIds` are assistant messages that belong to the work around them. */
export function buildTimelineSegments(
    itemOrder: readonly string[],
    itemKinds: readonly (SdkTurnItem["kind"] | undefined)[],
    foldedNoteIds = NO_NOTES,
): TimelineSegment[] {
    const segments: TimelineSegment[] = [];
    let currentWorkIds: string[] = [];

    const flushWorkGroup = (nextKind: SdkTurnItem["kind"] | undefined, isTrailing: boolean) => {
        if (currentWorkIds.length === 0) return;
        // A note may join at the front later: the key stays with the first step.
        const firstId =
            currentWorkIds.find((id) => !foldedNoteIds.has(id)) ?? currentWorkIds[0] ?? "group";
        segments.push({
            type: "work_group",
            groupKey: `work:${firstId}`,
            itemIds: currentWorkIds,
            hasFollowingAssistant: nextKind === "assistant_message",
            isTrailing,
        });
        currentWorkIds = [];
    };

    for (let i = 0; i < itemOrder.length; i += 1) {
        const itemId = itemOrder[i];
        const kind = itemKinds[i];
        if (!itemId) continue;
        if (isWorkLogKind(kind) || foldedNoteIds.has(itemId)) {
            currentWorkIds.push(itemId);
        } else {
            flushWorkGroup(kind, false);
            segments.push({ type: "item", itemId });
        }
    }
    flushWorkGroup(undefined, true);
    return segments;
}

/**
 * Visits assistant messages from last to first, telling for each what follows it in its turn: work
 * (a tool item or reasoning), and anything from the agent at all. Empty turn IDs are treated as
 * unknown boundaries and never merge across explicit turns.
 */
function visitAssistantMessages(
    itemOrder: readonly string[],
    itemsById: Readonly<Record<string, SdkTurnItem | undefined>>,
    visit: (
        item: SdkAssistantMessageItem,
        follows: { work: boolean; anyAgentItem: boolean },
    ) => void,
): void {
    let currentTurnId: string | null = null;
    let hasUnknownTurn = false;
    let work = false;
    let anyAgentItem = false;

    const resetTurn = () => {
        currentTurnId = null;
        hasUnknownTurn = false;
        work = false;
        anyAgentItem = false;
    };

    for (let i = itemOrder.length - 1; i >= 0; i -= 1) {
        const id = itemOrder[i];
        const item = id ? itemsById[id] : undefined;
        if (!item) continue;

        // A sent answer to a key request is a message from the owner, too.
        if (item.kind === "user_message" || item.kind === "secret_answer") {
            resetTurn();
            continue;
        }
        // Changes after its turn, so it says nothing about where one ends.
        if (item.kind === "secret_request") continue;

        const itemTurnId = item.turnId.trim();
        if (itemTurnId === "") {
            if (currentTurnId !== null) {
                resetTurn();
            }
            hasUnknownTurn = true;
        } else {
            if (hasUnknownTurn || (currentTurnId !== null && itemTurnId !== currentTurnId)) {
                resetTurn();
            }
            currentTurnId = itemTurnId;
        }

        if (item.kind === "assistant_message") {
            visit(item, { work, anyAgentItem });
            anyAgentItem = true;
        } else if (isToolItem(item) || item.kind === "reasoning") {
            work = true;
            anyAgentItem = true;
        } else if (item.kind === "proposed_plan") {
            anyAgentItem = true;
        }
    }
}

/**
 * Identifies assistant messages that represent intermediate thought process / narration rather
 * than the agent's answer to the user (the phone greys them):
 * - Explicit `phase === "commentary"` is always intermediate, `"final_answer"` never.
 * - While a turn is running (`activeTurnId`), unclassified assistant text in that turn stays
 *   provisionally muted until the turn settles or the provider marks it `final_answer`.
 * - Once settled, an unclassified assistant message followed in the same turn by any tool item
 *   or reasoning item stays intermediate.
 */
export function findIntermediateAssistantIds(
    itemOrder: readonly string[],
    itemsById: Readonly<Record<string, SdkTurnItem | undefined>>,
    activeTurnId?: string | null,
): Set<string> {
    const intermediate = new Set<string>();
    const liveTurnId = activeTurnId?.trim() || null;
    visitAssistantMessages(itemOrder, itemsById, (item, follows) => {
        const provisionalLive = liveTurnId !== null && item.turnId.trim() === liveTurnId;
        if (
            item.phase === "commentary" ||
            (item.phase !== "final_answer" && (follows.work || provisionalLive))
        ) {
            intermediate.add(item.id);
        }
    });
    return intermediate;
}

/** Parsed once per item object: the timeline asks again on every streamed chunk. */
const hasImagesByItem = new WeakMap<SdkAssistantMessageItem, boolean>();

function mayHaveImages(item: SdkAssistantMessageItem): boolean {
    // The missing part of a truncated message may hold one.
    if (item.textTruncated || item.generatedImages?.length) return true;
    let hasImages = hasImagesByItem.get(item);
    if (hasImages === undefined) {
        hasImages = markdownImageSources(item.text).length > 0;
        hasImagesByItem.set(item, hasImages);
    }
    return hasImages;
}

/**
 * Assistant messages that fold into the work around them: notes the agent wrote between steps, as
 * opposed to replies. A message marked `commentary` folds once anything else from the agent follows
 * it in its turn, an unmarked one once work does. A message with images never folds.
 */
export function findFoldedNoteIds(
    itemOrder: readonly string[],
    itemsById: Readonly<Record<string, SdkTurnItem | undefined>>,
): Set<string> {
    const folded = new Set<string>();
    visitAssistantMessages(itemOrder, itemsById, (item, follows) => {
        if (item.phase === "final_answer") return;
        const isNote = item.phase === "commentary" ? follows.anyAgentItem : follows.work;
        if (isNote && !mayHaveImages(item)) folded.add(item.id);
    });
    return folded;
}

/**
 * In minimal chat mode (work details hidden), shows a single "Working…" indicator while a turn
 * is active unless the agent is waiting on a user request or already streaming a visible reply.
 */
export function shouldShowMinimalWorkingIndicator(
    itemOrder: readonly string[],
    itemsById: Readonly<Record<string, SdkTurnItem | undefined>>,
    isSessionWorking: boolean,
    pendingRequestsCount: number,
): boolean {
    if (!isSessionWorking || pendingRequestsCount > 0) return false;
    const lastId = itemOrder[itemOrder.length - 1];
    const lastItem = lastId ? itemsById[lastId] : undefined;
    if (
        lastItem?.kind === "assistant_message" &&
        lastItem.streaming &&
        lastItem.phase !== "commentary" &&
        (lastItem.text.trim().length > 0 || (lastItem.generatedImages?.length ?? 0) > 0)
    ) {
        return false;
    }
    if (
        lastItem?.kind === "proposed_plan" &&
        lastItem.streaming &&
        lastItem.markdown.trim().length > 0
    ) {
        return false;
    }
    return true;
}
