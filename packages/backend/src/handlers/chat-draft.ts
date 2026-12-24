import { CHAT_DRAFT_MAX_LENGTH, MSG } from "@taskflow/shared";
import type {
    ChatDraft,
    ChatDraftBase,
    ChatDraftLeavePayload,
    ChatDraftListResponse,
    ChatDraftSavePayload,
    ChatDraftSaveResponse,
    ChatDraftSource,
    WsEvent,
} from "@taskflow/shared";
import type { ChatDraftService } from "../services/chat-draft-service";
import type { createSessionLifecycle } from "../services/session-lifecycle";
import type { ClientContext, Router } from "../ws/router";
import type { BroadcastOptions } from "../ws/terminal-broadcaster";

type MobileEligibility = Pick<ReturnType<typeof createSessionLifecycle>, "isSessionMobileEligible">;

interface ChatDraftHandlerDeps {
    router: Router;
    chatDrafts: ChatDraftService;
    sessionLifecycle: MobileEligibility;
}

interface ChatDraftPublisherDeps extends MobileEligibility {
    broadcast: (event: WsEvent, opts?: BroadcastOptions) => void;
}

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

function asRecord(payload: unknown): Record<string, unknown> {
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
        throw new Error("Invalid draft request");
    }
    return payload as Record<string, unknown>;
}

function readId(record: Record<string, unknown>, field: string): string {
    const value = record[field];
    if (typeof value !== "string" || !ID_PATTERN.test(value)) {
        throw new Error(`Field "${field}" must be 1-64 URL-safe characters`);
    }
    return value;
}

/** An optional field that is only ever `true`. */
function readFlag(record: Record<string, unknown>, field: string): boolean {
    const value = record[field];
    if (value !== undefined && value !== true) throw new Error(`Field "${field}" must be true`);
    return value === true;
}

function readBase({ base }: Record<string, unknown>): ChatDraftBase | null {
    if (base === null) return null;
    if (typeof base !== "object") throw new Error('Field "base" must be an object or null');
    const record = asRecord(base);
    const { revision } = record;
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) {
        throw new Error('Field "revision" must be a whole number');
    }
    return { draftId: readId(record, "draftId"), revision };
}

function parseSave(payload: unknown): ChatDraftSavePayload {
    const record = asRecord(payload);
    const { text, editedAgoMs } = record;
    const tooLong = readFlag(record, "tooLong");
    if (typeof text !== "string" || text.length > (tooLong ? 0 : CHAT_DRAFT_MAX_LENGTH)) {
        throw new Error(
            `Field "text" must be a string of at most ${CHAT_DRAFT_MAX_LENGTH} characters, and empty with "tooLong"`,
        );
    }
    if (typeof editedAgoMs !== "number" || !Number.isFinite(editedAgoMs)) {
        throw new Error('Field "editedAgoMs" must be a number');
    }
    return {
        sessionId: readId(record, "sessionId"),
        deviceId: readId(record, "deviceId"),
        saveId: readId(record, "saveId"),
        base: readBase(record),
        text,
        editedAgoMs,
        ...(tooLong && { tooLong }),
        ...(readFlag(record, "left") && { left: true }),
    };
}

function parseLeave(payload: unknown): ChatDraftLeavePayload {
    const record = asRecord(payload);
    return {
        sessionId: readId(record, "sessionId"),
        deviceId: readId(record, "deviceId"),
        draftId: readId(record, "draftId"),
    };
}

/** `SdkSessionPromptPayload.draft`. */
export function parseChatDraftSource(value: unknown): ChatDraftSource {
    const record = asRecord(value);
    return {
        deviceId: readId(record, "deviceId"),
        base: readBase(record),
        saveId: record.saveId === null ? null : readId(record, "saveId"),
    };
}

/** Tells every desktop client, and the phones if they may open the chat. */
export function chatDraftPublisher({
    broadcast,
    isSessionMobileEligible,
}: ChatDraftPublisherDeps): (draft: ChatDraft) => Promise<void> {
    return async (draft) => {
        const event: WsEvent = { type: MSG.CHAT_DRAFT_CHANGED, payload: draft };
        broadcast(event, { audience: "local" });
        if (await isSessionMobileEligible(draft.sessionId)) {
            broadcast(event, { audience: "mobile" });
        }
    };
}

export function registerChatDraftHandlers({
    router,
    chatDrafts,
    sessionLifecycle,
}: ChatDraftHandlerDeps): void {
    /** For a phone, the check that the service makes right before a change. */
    function accessCheck(ctx: ClientContext, sessionId: string) {
        if (ctx.principal !== "mobile") return undefined;
        return async () => {
            if (!(await sessionLifecycle.isSessionMobileEligible(sessionId))) {
                throw new Error("Session is not accessible from mobile");
            }
        };
    }

    /**
     * Apps take a list as the truth, so it is read last, with nothing awaited after it: it
     * must not be older than an event they already have.
     */
    async function listForMobile(): Promise<ChatDraftListResponse> {
        const eligible = new Map<string, boolean>();
        for (;;) {
            const { drafts, unreadable } = chatDrafts.list();
            const unchecked = [...drafts.map(({ sessionId }) => sessionId), ...unreadable].filter(
                (id) => !eligible.has(id),
            );
            if (unchecked.length === 0) {
                return {
                    drafts: drafts.filter(({ sessionId }) => eligible.get(sessionId)),
                    unreadable: unreadable.filter((id) => eligible.get(id)),
                };
            }
            await Promise.all(
                unchecked.map(async (id) => {
                    eligible.set(id, await sessionLifecycle.isSessionMobileEligible(id));
                }),
            );
        }
    }

    router.register(MSG.CHAT_DRAFT_LIST, async (_payload, ctx): Promise<ChatDraftListResponse> =>
        ctx.principal === "mobile" ? listForMobile() : chatDrafts.list(),
    );

    router.register(MSG.CHAT_DRAFT_SAVE, async (payload, ctx): Promise<ChatDraftSaveResponse> => {
        const save = parseSave(payload);
        return chatDrafts.save(save, accessCheck(ctx, save.sessionId));
    });

    router.register(MSG.CHAT_DRAFT_LEAVE, async (payload, ctx) => {
        const leave = parseLeave(payload);
        await chatDrafts.leave(leave, accessCheck(ctx, leave.sessionId));
        return { success: true };
    });
}
