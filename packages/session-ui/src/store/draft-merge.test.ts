import { describe, expect, test } from "bun:test";
import { CHAT_DRAFT_MAX_LENGTH, type ChatDraft } from "@taskflow/shared";
import {
    NEW_DRAFT_RECORD,
    caretAfterMerge,
    isUnsaved,
    mergeRemoteDraft,
    settleSentDraft,
    type DraftSyncRecord,
} from "./draft-merge";

const ME = "phone";
const LONG = "x".repeat(CHAT_DRAFT_MAX_LENGTH + 1);

function remote(text: string, revision: number, overrides: Partial<ChatDraft> = {}): ChatDraft {
    return {
        sessionId: "s1",
        draftId: "d1",
        revision,
        text,
        tooLong: false,
        emptiedAt: text === "" ? revision : 0,
        editedAt: "2026-12-24T10:00:00.000Z",
        editedBy: "mac",
        listed: false,
        devices: {},
        ...overrides,
    };
}

function confirmed(
    confirmedText: string,
    revision: number,
    overrides: Partial<DraftSyncRecord> = {},
): DraftSyncRecord {
    return { ...NEW_DRAFT_RECORD, draftId: "d1", revision, confirmedText, ...overrides };
}

describe("mergeRemoteDraft", () => {
    test("adopts the remote text when nothing is unsaved", () => {
        expect(
            mergeRemoteDraft("Fix", confirmed("Fix", 3), remote("Fix login", 4), ME, "event"),
        ).toEqual({ text: "Fix login", record: confirmed("Fix login", 4) });
    });

    test("adopts an emptied remote when nothing is unsaved", () => {
        expect(mergeRemoteDraft("Fix", confirmed("Fix", 3), remote("", 4), ME, "event")).toEqual({
            text: "",
            record: confirmed("", 4),
        });
    });

    test("a save whose answer was lost, and whose text another device then sent, leaves nothing", () => {
        const text = "Fix login and logout";
        const record = confirmed("Fix login", 3, {
            pending: { saveId: "save-1", text, base: { draftId: "d1", revision: 3 } },
            editedAt: 1000,
        });
        const sent = remote("", 5, {
            devices: { [ME]: { saveId: "save-1", revision: 4, messageId: null } },
        });
        expect(mergeRemoteDraft(text, record, sent, ME, "answer")).toEqual({
            text: "",
            record: confirmed("", 5),
        });
    });

    test("keeps only what was added after the confirmed text once that was sent elsewhere", () => {
        const record = confirmed("Fix login", 3, { editedAt: 1000 });
        expect(
            mergeRemoteDraft("Fix login and logout", record, remote("", 4), ME, "event"),
        ).toEqual({ text: "and logout", record: confirmed("", 4, { editedAt: 1000 }) });
    });

    test("keeps the whole text when the confirmed part itself was changed", () => {
        const merged = mergeRemoteDraft(
            "Fix the login",
            confirmed("Fix login", 3),
            remote("", 4),
            ME,
            "event",
        );
        expect(merged).toEqual({ text: "Fix the login", record: confirmed("", 4) });
    });

    test("takes the longer text when one begins with the other", () => {
        const merged = mergeRemoteDraft(
            "Fix login",
            confirmed("Fix", 1),
            remote("Fix login now", 2),
            ME,
            "event",
        );
        expect(merged.text).toBe("Fix login now");
        expect(isUnsaved(merged.text, merged.record)).toBe(false);
    });

    test("puts the other device's text below when both wrote something else", () => {
        const merged = mergeRemoteDraft("xyz", confirmed("", 1), remote("abc", 2), ME, "event");
        expect(merged).toEqual({ text: "xyz\n\nabc", record: confirmed("abc", 2) });
    });

    test("keeps the own text when it begins with the other device's", () => {
        const merged = mergeRemoteDraft(
            "hello you",
            confirmed("", 1),
            remote("hello", 2),
            ME,
            "event",
        );
        expect(merged).toEqual({ text: "hello you", record: confirmed("hello", 2) });
    });

    test.each([
        ["", "from phone"],
        ["typed since", "from phone\n\ntyped since"],
    ])(
        "the other device's text that was put below goes once it sent it (%p left)",
        (left, text) => {
            const both = mergeRemoteDraft(
                "from phone",
                confirmed("", 1),
                remote("from mac", 2),
                ME,
                "event",
            );
            const merged = mergeRemoteDraft(
                both.text,
                both.record,
                remote(left, 3, { emptiedAt: 3 }),
                ME,
                "event",
            );
            expect(merged).toEqual({ text, record: confirmed(left, 3) });
        },
    );

    test("the other device's text that was put below is replaced when it typed on", () => {
        const both = mergeRemoteDraft(
            "from phone",
            confirmed("", 1),
            remote("from mac", 2),
            ME,
            "event",
        );
        const longer = mergeRemoteDraft(
            both.text,
            both.record,
            remote("from mac, longer", 3),
            ME,
            "event",
        );
        expect(longer.text).toBe("from phone\n\nfrom mac, longer");
        const sent = mergeRemoteDraft(longer.text, longer.record, remote("", 4), ME, "event");
        expect(sent.text).toBe("from phone");
    });

    test("an own save coming back doesn't bring deleted words back", () => {
        const record = confirmed("hello", 1, {
            pending: {
                saveId: "save-1",
                text: "hello world",
                base: { draftId: "d1", revision: 1 },
            },
            editedAt: 1000,
        });
        const saved = remote("hello world", 2, {
            devices: { [ME]: { saveId: "save-1", revision: 2, messageId: null } },
        });
        expect(mergeRemoteDraft("hello", record, saved, ME, "event")).toEqual({
            text: "hello",
            record: confirmed("hello world", 2, { editedAt: 1000 }),
        });
    });

    test.each([2, 3])("an event with revision %d changes nothing at revision 3", (revision) => {
        const record = confirmed("Fix login", 3);
        expect(mergeRemoteDraft("Fix login", record, remote("old", revision), ME, "event")).toEqual(
            { text: "Fix login", record },
        );
    });

    test("an answer with an older revision keeps the text and takes over that revision", () => {
        const merged = mergeRemoteDraft(
            "Fix login",
            confirmed("Fix login", 3),
            remote("Fix", 2),
            ME,
            "answer",
        );
        expect(merged).toEqual({ text: "Fix login", record: confirmed("Fix", 2) });
    });

    test("keeps the unsent rest and the added words when another device sent the first part", () => {
        const merged = mergeRemoteDraft(
            "Fix login and logout quickly",
            confirmed("Fix login and logout", 3),
            remote("and logout", 4, { emptiedAt: 4 }),
            ME,
            "event",
        );
        expect(merged).toEqual({
            text: "and logout quickly",
            record: confirmed("and logout", 4),
        });
    });

    test("another draft replaces the text, also an unsaved one", () => {
        const merged = mergeRemoteDraft(
            "from before the closing",
            confirmed("from", 7),
            remote("new", 1, { draftId: "d2" }),
            ME,
            "event",
        );
        expect(merged).toEqual({ text: "new", record: confirmed("new", 1, { draftId: "d2" }) });
    });

    test("a stored text that was never synced survives an emptied remote", () => {
        const merged = mergeRemoteDraft("typed", NEW_DRAFT_RECORD, remote("", 4), ME, "answer");
        expect(merged).toEqual({ text: "typed", record: confirmed("", 4) });
    });

    describe("a text that is too long to be synced", () => {
        const tooLong = (revision: number, overrides: Partial<ChatDraft> = {}) =>
            remote("", revision, { tooLong: true, emptiedAt: 0, ...overrides });

        test("isn't replaced by another text", () => {
            const merged = mergeRemoteDraft(
                LONG,
                confirmed("Fix", 1),
                remote("abc", 2),
                ME,
                "event",
            );
            expect(merged.text).toBe(`${LONG}\n\nabc`);
        });

        test.each([
            ["cleared", ""],
            ["sent the first part", "rest"],
        ])("stays whole when it is confirmed and another device %s", (_, text) => {
            for (const added of ["", " and more"]) {
                const mine = LONG + added;
                const merged = mergeRemoteDraft(
                    mine,
                    confirmed(LONG, 3),
                    remote(text, 5, { emptiedAt: 5 }),
                    ME,
                    "event",
                );
                expect(merged.text.startsWith(mine)).toBe(true);
            }
        });

        test("isn't saved again because another device has one too", () => {
            const merged = mergeRemoteDraft(LONG, confirmed("", 1), tooLong(2), ME, "event");
            expect(merged).toEqual({ text: LONG, record: confirmed(LONG, 2) });
        });
    });
});

describe("isUnsaved", () => {
    test("tells whether the backend lacks the text", () => {
        expect(isUnsaved("Fix", confirmed("Fix", 1))).toBe(false);
        expect(isUnsaved("Fix it", confirmed("Fix", 1))).toBe(true);
        expect(isUnsaved("", NEW_DRAFT_RECORD)).toBe(false);
        expect(isUnsaved(LONG, confirmed(LONG, 1))).toBe(true);
    });
});

describe("settleSentDraft", () => {
    test("takes over what another device had added", () => {
        expect(settleSentDraft("", remote("and logout", 4))).toEqual({
            text: "and logout",
            record: confirmed("and logout", 4),
        });
    });

    test("keeps what was typed during the send as unsaved", () => {
        const settled = settleSentDraft("hello again", remote("", 4));
        expect(settled).toEqual({ text: "hello again", record: confirmed("", 4) });
        expect(isUnsaved(settled.text, settled.record)).toBe(true);
    });
});

describe("a new revision with the same text", () => {
    test("leaves what this device deleted or rewrote", () => {
        const known = confirmed("Fix the login", 1, { editedAt: 5 });
        for (const own of ["Fix logout", "Fix the", "", "Fix the login now"]) {
            // Another device's message took nothing out of the draft.
            const merged = mergeRemoteDraft(own, known, remote("Fix the login", 2), ME, "event");
            expect(merged).toEqual({
                text: own,
                record: confirmed("Fix the login", 2, { editedAt: 5 }),
            });
        }
    });
});

test("the same text typed again after a send is another device's new one", () => {
    const again = remote("continue", 3, { emptiedAt: 2 });
    const merge = (own: string) =>
        mergeRemoteDraft(own, confirmed("continue", 1), again, ME, "answer").text;
    expect(merge("")).toBe("continue");
    expect(merge("go on")).toBe("go on\n\ncontinue");
});

describe("caretAfterMerge", () => {
    const at = (before: string, after: string, caret = before.length) =>
        caretAfterMerge(before, after, caret);

    test("stays when the other text went below, also at the end of the own one", () => {
        expect(at("mine", "mine\n\ntheirs")).toBe(4);
        expect(at("mine", "mine\n\ntheirs", 2)).toBe(2);
    });

    test("stays in a text whose beginning didn't change", () => {
        expect(at("hello you", "hello world", 5)).toBe(5);
        expect(at("hello you", "hello you two", 5)).toBe(5);
    });

    test("follows the end of a text that another device goes on with", () => {
        expect(at("hello", "hello world")).toBe(11);
        expect(at("hello", "help")).toBe(4);
        expect(at("", "hello")).toBe(5);
    });

    test("stays at its words when the beginning was sent", () => {
        expect(at("Fix login and logout", "and logout", 13)).toBe(3);
        expect(at("Fix login and logout", "and logout", 2)).toBe(0);
    });
});
