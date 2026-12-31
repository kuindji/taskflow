import { createCipheriv, createHmac, randomBytes } from "node:crypto";
import type { PushAlertData, PushRelayAccess } from "@taskflow/shared";
import type { PushEnvelope } from "@taskflow/shared/push-relay";

/** What only the phone can read. */
export interface PushContents {
    text: string;
    /** Shows Approve and Deny. */
    answerable: boolean;
    /** The phone groups its notifications by it. */
    thread: string;
    data: PushAlertData;
}

/** The phone's `PushEnvelope.swift` uses the same. */
const ADDITIONAL_DATA = Buffer.from("taskflow-push-v1");
const NONCE_BYTES = 12;
/** The contents are padded to a multiple of this, so their length says little. */
const BLOCK_BYTES = 256;
/** The IDs alone fill most of one block. With two, nearly every alert is the same length. */
const MIN_BYTES = 2 * BLOCK_BYTES;
/** Encoded, it leaves room for the rest of Apple's 4096 bytes. */
const MAX_BYTES = 7 * BLOCK_BYTES;
const LONE_SURROGATE = /\p{Surrogate}/gu;
const ELLIPSIS = "…";
const GROUP_LENGTH = 32;

const characters = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function encode({ text, answerable, thread, data }: PushContents, pad = ""): Buffer {
    return Buffer.from(JSON.stringify({ text, answerable, thread, data, pad }));
}

/** Its length inside a JSON text. */
function encodedLength(text: string): number {
    return Buffer.byteLength(JSON.stringify(text)) - 2;
}

/** Cut between characters, so that no emoji is torn in two. */
function shorten(text: string, maxBytes: number): string {
    if (encodedLength(text) <= maxBytes) return text;
    let kept = "";
    let length = encodedLength(ELLIPSIS);
    for (const { segment } of characters.segment(text)) {
        length += encodedLength(segment);
        if (length > maxBytes) break;
        kept += segment;
    }
    return kept + ELLIPSIS;
}

/** Throws when the IDs leave no room for a text. */
export function sealPush(
    { id, secret }: PushRelayAccess["key"],
    contents: PushContents,
    nonce: Uint8Array = randomBytes(NONCE_BYTES),
): PushEnvelope {
    const room = MAX_BYTES - encode({ ...contents, text: "" }).length;
    if (room < encodedLength(ELLIPSIS)) throw new RangeError("The notification is too long.");
    // Swift's JSON decoder refuses half a surrogate pair.
    const text = shorten(contents.text.replace(LONE_SURROGATE, "\uFFFD"), room);
    const fitted = { ...contents, text };
    const { length } = encode(fitted);
    const padded = Math.max(MIN_BYTES, Math.ceil(length / BLOCK_BYTES) * BLOCK_BYTES);

    const cipher = createCipheriv("aes-256-gcm", Buffer.from(secret, "base64url"), nonce);
    cipher.setAAD(ADDITIONAL_DATA);
    const sealed = Buffer.concat([
        cipher.update(encode(fitted, " ".repeat(padded - length))),
        cipher.final(),
        cipher.getAuthTag(),
    ]);
    return {
        v: 1,
        k: id,
        n: Buffer.from(nonce).toString("base64url"),
        c: sealed.toString("base64url"),
    };
}

/** A name for a chat that the relay and Apple can compare but not read. */
export function pushGroup(groupKey: string, id: string): string {
    return createHmac("sha256", groupKey).update(id).digest("hex").slice(0, GROUP_LENGTH);
}
