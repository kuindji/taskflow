import type { AgentType } from "@taskflow/shared";
import { realFolder } from "../utils/real-folder";
import type { ClosedChatStore } from "./closed-chat-store";
import { WRITES_AT_LAUNCH } from "./native-session-discovery";
import type {
    acquireNativeSessionLaunchLock,
    captureNativeSessionIds,
    discoverNativeSessionId,
    findNativeSessionId,
    ReleaseLaunchLock,
    tryAcquireNativeSessionLaunchLock,
} from "./native-session-discovery";
import type { TaskStore } from "./task-store";

export interface NativeSessionDiscovery {
    acquire: typeof acquireNativeSessionLaunchLock;
    tryAcquire: typeof tryAcquireNativeSessionLaunchLock;
    capture: typeof captureNativeSessionIds;
    /** The search while an agent starts. */
    discover: typeof discoverNativeSessionId;
    /** One look, later. */
    find: typeof findNativeSessionId;
}

/** A terminal launch whose agent doesn't say which conversation it writes. */
export interface ConversationSearch {
    type: AgentType;
    /** From `realFolder`. */
    cwd: string;
    homeDir?: string;
    /** The conversations that were there before the launch. */
    baseline: ReadonlySet<string>;
    startedAt: number;
    /** When its process ended. */
    endedAt?: number;
    wasUsed: () => boolean;
    /** Whether it may have written more conversations than the one that was found. */
    mayHaveLeft?: () => boolean;
    /** Once found. */
    nativeSessionId?: string;
}

interface HeldLock {
    users: number;
    release: Promise<ReleaseLaunchLock | null>;
}

interface ConversationFinderDeps {
    discovery: NativeSessionDiscovery;
    taskStore: TaskStore;
    closedChats?: ClosedChatStore;
    instanceId: string;
}

/**
 * Tells which conversation on disk belongs to which terminal chat. It never
 * guesses: a single new conversation proves nothing while another chat could
 * have written it.
 */
export function createConversationFinder(deps: ConversationFinderDeps) {
    const { discovery, taskStore, closedChats, instanceId } = deps;
    /** The launches that may still get a conversation, and those one of them overlapped. */
    const searches = new Set<ConversationSearch>();
    /** Every conversation this backend's chats have had, those of deleted chats too. */
    const known = new Set<string>();
    /** Launches that ended and were looked at for the last time. */
    const settled = new WeakSet<ConversationSearch>();
    const locks = new Map<ConversationSearch, HeldLock>();

    const overlap = (a: ConversationSearch, b: ConversationSearch) =>
        a.startedAt <= (b.endedAt ?? Infinity) && b.startedAt <= (a.endedAt ?? Infinity);

    /** Another chat of this instance that may have written a conversation in the same folder. */
    function hasRival(search: ConversationSearch): boolean {
        return [...searches].some(
            (other) =>
                other !== search &&
                (other.nativeSessionId === undefined || other.mayHaveLeft?.()) &&
                other.type === search.type &&
                other.cwd === search.cwd &&
                other.homeDir === search.homeDir &&
                (other.wasUsed() || WRITES_AT_LAUNCH.has(other.type)) &&
                overlap(search, other),
        );
    }

    /**
     * The conversations other chats hold. Null when a chat of another instance may
     * have written one, or when that can't be told right now.
     */
    async function takenIds(search: ConversationSearch): Promise<Set<string> | null> {
        const unreadable = new Set<string>();
        const [tasks, projects] = await Promise.all([
            taskStore.listTasks(undefined, unreadable),
            taskStore.listProjects(unreadable),
        ]);
        if (unreadable.size > 0) return null;
        const shared = [...tasks, ...projects].flatMap((owner) => owner.sessions);
        const foreignRival = shared.some(
            (ref) =>
                ref.instance !== undefined &&
                ref.instance !== instanceId &&
                ref.nativeSessionId === undefined &&
                ref.type === search.type &&
                ref.cwd !== undefined &&
                realFolder(ref.cwd) === search.cwd &&
                ref.agentHomeDir === search.homeDir,
        );
        if (foreignRival) return null;
        const refs = [
            ...shared,
            ...taskStore.getMasterSessions(),
            ...(closedChats?.all().map((entry) => entry.ref) ?? []),
        ];
        return new Set([...search.baseline, ...refs.flatMap((ref) => ref.nativeSessionId ?? [])]);
    }

    /** The launch lock is shared: a close may look while the chat's own launch search has it. */
    function holdLock(search: ConversationSearch, acquire: () => HeldLock["release"]) {
        const lock = locks.get(search) ?? { users: 0, release: acquire() };
        lock.users++;
        locks.set(search, lock);
        let isDone = false;
        return {
            acquired: lock.release.then((held) => held !== null),
            async done() {
                if (isDone) return;
                isDone = true;
                lock.users--;
                if (lock.users > 0) return;
                locks.delete(search);
                await (
                    await lock.release
                )?.();
            },
        };
    }

    return {
        /** Only so that the others know of it: this one isn't looked for. */
        add(search: ConversationSearch): void {
            searches.add(search);
        },

        /** Call before the baseline is taken, with the launch lock held. Returns what lets go of it. */
        begin(search: ConversationSearch, release: ReleaseLaunchLock): () => Promise<void> {
            searches.add(search);
            return holdLock(search, () => Promise.resolve(release)).done;
        },

        /** The process ended. It still counts for the others, and may be looked at. */
        end(search: ConversationSearch): void {
            search.endedAt ??= Date.now();
        },

        /** Nobody will look for this one any more. */
        settle(search: ConversationSearch): void {
            search.endedAt ??= Date.now();
            settled.add(search);
            const waiting = [...searches].filter((other) => !settled.has(other));
            for (const other of searches) {
                if (!settled.has(other)) continue;
                if (!waiting.some((open) => overlap(open, other))) searches.delete(other);
            }
        },

        /** A chat has this conversation, so no search may return it. */
        noteTaken(nativeSessionId: string): void {
            known.add(nativeSessionId);
        },

        /**
         * One look, if one is due. `claim` runs while the launch lock is held, so no
         * other instance can take the conversation before its id is stored.
         */
        async look(
            search: ConversationSearch,
            claim: (nativeSessionId: string) => Promise<unknown>,
        ): Promise<void> {
            if (search.nativeSessionId || !search.wasUsed() || hasRival(search)) return;
            const { type, cwd, homeDir, startedAt } = search;
            const lock = holdLock(search, () => discovery.tryAcquire(type, homeDir));
            try {
                if (!(await lock.acquired)) return;
                const taken = await takenIds(search);
                if (!taken) return;
                const exclude = new Set([...taken, ...known]);
                const found = await discovery.find({ type, cwd, homeDir, startedAt, exclude });
                if (found) await claim(found);
            } finally {
                await lock.done();
            }
        },

        /** Give this conversation to the search, unless another chat has or may have written it. */
        async take(search: ConversationSearch, nativeSessionId: string): Promise<boolean> {
            const taken = await takenIds(search);
            // Nothing below waits, so no other search can take it in between.
            if (!taken || taken.has(nativeSessionId) || known.has(nativeSessionId)) return false;
            if (search.nativeSessionId || hasRival(search)) return false;
            search.nativeSessionId = nativeSessionId;
            known.add(nativeSessionId);
            return true;
        },
    };
}
