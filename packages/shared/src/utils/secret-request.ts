// Ported from t3code (MIT): packages/contracts/src/secretRequest.ts and packages/client-runtime/src/secretRequest.ts at 38ca159 (page links, reason parts and inputs, without translations).
import type {
    SdkSecretRequestItem,
    SecretRequestDetails,
    SecretRequestField,
} from "../types/secret-request";
import { isTaskflowToolName } from "./taskflow-tool-name";

export const REQUEST_SECRET_TOOL_NAME = "request_secret";

/** The key of the value in a request without fields. */
export const SINGLE_SECRET_KEY = "value";

/** How an agent uses a saved file. In the tool's description and in every late answer. */
export const SECRET_FILE_GUIDE =
    "Read a file only inside the command that needs it. Pass the value through the environment or stdin, not as an argument, " +
    'for example OPENAI_API_KEY="$(cat <file>)" bun test.';

/** What an agent is told about an answer, in the tool's result and in a late answer. */
export const SECRET_SAVED_GUIDE = `${SECRET_FILE_GUIDE} Never print it. The files are deleted 24 hours after they were saved.`;
export const SECRET_DECLINED_GUIDE =
    "Don't ask for it again, in the chat or elsewhere. Say what is blocked and go on without it.";

export const SECRET_REQUEST_MAX_FIELDS = 8;
const MAX_LINE_LENGTH = 200;
const MAX_REASON_LENGTH = 2000;
const MAX_URL_LENGTH = 2000;
const MAX_VALUE_LENGTH = 4096;
/** Five open cards fit into a chat's snapshot. */
const MAX_DETAILS_BYTES = 16 * 1024;
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;

export function isRequestSecretToolName(toolName: string): boolean {
    return isTaskflowToolName(toolName, REQUEST_SECRET_TOOL_NAME);
}

/** Pending, or answered but unconfirmed: the owner has something to do. */
export function isOpenSecretRequest(item: SdkSecretRequestItem): boolean {
    return item.status === "pending" || item.delivery === "unconfirmed";
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readText(value: unknown, name: string, maxLength: number): string {
    const text = typeof value === "string" ? value.trim() : "";
    if (!text) throw new Error(`"${name}" is required and must be text.`);
    if (text.length > maxLength) {
        throw new Error(`"${name}" can have up to ${maxLength} characters.`);
    }
    return text;
}

function readLine(value: unknown, name: string, maxLength = MAX_LINE_LENGTH): string {
    const text = readText(value, name, maxLength);
    if (/[\p{Cc}\u2028\u2029]/u.test(text)) throw new Error(`"${name}" must be one line.`);
    return text;
}

function readFlag(value: unknown, name: string): boolean {
    if (typeof value !== "boolean") throw new Error(`"${name}" must be true or false.`);
    return value;
}

// Some agents send null for an optional value they leave out.
function isGiven(value: unknown): boolean {
    return value !== undefined && value !== null;
}

function readField(value: unknown, index: number): SecretRequestField {
    const at = `fields[${index}]`;
    if (!isRecord(value)) throw new Error(`"${at}" must be an object with a name and a label.`);
    const { name } = value;
    if (typeof name !== "string" || !FIELD_NAME.test(name)) {
        throw new Error(
            `"${at}.name" must start with a letter and have up to 32 letters, digits or underscores.`,
        );
    }
    return {
        name,
        label: readLine(value.label, `${at}.label`),
        ...(isGiven(value.placeholder)
            ? { placeholder: readLine(value.placeholder, `${at}.placeholder`) }
            : {}),
        ...(isGiven(value.secret) ? { secret: readFlag(value.secret, `${at}.secret`) } : {}),
        ...(isGiven(value.optional)
            ? { optional: readFlag(value.optional, `${at}.optional`) }
            : {}),
    };
}

function readFields(value: unknown): SecretRequestField[] {
    if (!Array.isArray(value) || value.length === 0 || value.length > SECRET_REQUEST_MAX_FIELDS) {
        throw new Error(`"fields" must be a list of 1 to ${SECRET_REQUEST_MAX_FIELDS} values.`);
    }
    const fields = value.map(readField);
    const names = new Set<string>();
    for (const { name } of fields) {
        if (names.has(name)) throw new Error(`"fields" has the name "${name}" twice.`);
        names.add(name);
    }
    return fields;
}

function readUrl(value: unknown): string {
    const url = readLine(value, "url", MAX_URL_LENGTH);
    if (!secretRequestPageUrl(url)) throw new Error('"url" must be an http or https address.');
    return url;
}

/** Throws an Error whose message tells the agent what to fix. */
export function parseSecretRequestDetails(args: unknown): SecretRequestDetails {
    if (!isRecord(args)) throw new Error("The request must be an object.");
    const details: SecretRequestDetails = {
        label: readLine(args.label, "label"),
        reason: readText(args.reason, "reason", MAX_REASON_LENGTH),
        ...(isGiven(args.url) ? { url: readUrl(args.url) } : {}),
        ...(isGiven(args.placeholder)
            ? { placeholder: readLine(args.placeholder, "placeholder") }
            : {}),
        ...(isGiven(args.fields) ? { fields: readFields(args.fields) } : {}),
    };
    if (new TextEncoder().encode(JSON.stringify(details)).length > MAX_DETAILS_BYTES) {
        throw new Error("The request is larger than 16 KB. Use shorter texts.");
    }
    return details;
}

/** Normalized values, or an Error naming the field. The message never contains a value. */
export function readSecretValues(
    details: SecretRequestDetails,
    values: unknown,
): Record<string, string> {
    if (!isRecord(values)) throw new Error("The values must be an object.");
    const inputs = secretRequestInputs(details);
    // The key isn't repeated: a mixed-up client could have put the value there.
    if (Object.keys(values).some((key) => !inputs.some((input) => input.key === key))) {
        throw new Error("The answer has a value that the request didn't ask for.");
    }
    const saved: Record<string, string> = {};
    for (const { key, optional } of inputs) {
        const typed = Object.hasOwn(values, key) ? values[key] : "";
        if (typeof typed !== "string") throw new Error(`"${key}" must be text.`);
        const value = typed.replace(/\r?\n$/, "");
        if (value === "") {
            if (optional) continue;
            throw new Error(`"${key}" is missing.`);
        }
        if (/[\r\n]/.test(value)) throw new Error(`"${key}" must be one line.`);
        if (value.length > MAX_VALUE_LENGTH) {
            throw new Error(`"${key}" can have up to ${MAX_VALUE_LENGTH} characters.`);
        }
        saved[key] = value;
    }
    if (Object.keys(saved).length === 0) throw new Error("Fill in at least one value.");
    return saved;
}

export interface SecretRequestInput {
    /** Key in the reply's `values`. */
    key: string;
    label: string;
    placeholder: string;
    /** Masked, with a toggle to show it. */
    secret: boolean;
    optional: boolean;
}

/** The card's inputs. The label says when one is optional. */
export function secretRequestInputs(details: SecretRequestDetails): SecretRequestInput[] {
    if (details.fields === undefined) {
        return [
            {
                key: SINGLE_SECRET_KEY,
                label: details.label,
                placeholder: details.placeholder ?? "Paste the secret",
                secret: true,
                optional: false,
            },
        ];
    }
    return details.fields.map((field) => {
        const optional = field.optional === true;
        return {
            key: field.name,
            label: optional ? `${field.label} (optional)` : field.label,
            placeholder: field.placeholder ?? "",
            secret: field.secret !== false,
            optional,
        };
    });
}

/** The http(s) page a card may open, or null for anything else. */
function secretRequestPageUrl(value: string): URL | null {
    // React Native's URL has no `canParse`.
    try {
        const url = new URL(value);
        return (url.protocol === "https:" || url.protocol === "http:") && url.host !== ""
            ? url
            : null;
    } catch {
        return null;
    }
}

// Backticks, <angle brackets> and markdown link targets (balanced parentheses allowed) keep their
// exact text; a bare link drops trailing sentence punctuation.
const REASON_LINK =
    /`(https?:\/\/[^`\s]+)`|<(https?:\/\/[^>\s]+)>|\]\((https?:\/\/(?:[^()\s]|\([^()\s]*\))+)\)|(https?:\/\/(?:[^\s<>"'`[\]]|\[[^\s<>"'`[\]]*\])+)/giu;

/** Drops trailing sentence punctuation; a `)` stays when the link opened a matching `(`. */
function trimPunctuation(link: string): string {
    let end = link.length;
    let extraClosers = 0;
    for (const char of link) {
        if (char === "(") extraClosers -= 1;
        if (char === ")") extraClosers += 1;
    }
    while (end > 0 && ".,;:!?)".includes(link.charAt(end - 1))) {
        if (link.charAt(end - 1) === ")") {
            if (extraClosers <= 0) break;
            extraClosers -= 1;
        }
        end -= 1;
    }
    return link.slice(0, end);
}

/** Drops a closing `*` or `_` run only when the same run opened emphasis before the link and is still open. */
function trimEmphasis(link: string, before: string): string {
    const run = /(\*{1,3}|_{1,3})$/u.exec(link)?.[1];
    if (run === undefined) return link;
    const escaped = run.replaceAll("*", "\\*");
    // Nested emphasis (`**_url_**`) opens one run right after another.
    const opener = [...before.matchAll(new RegExp(`(?:^|[\\s(*_])${escaped}(?=\\S|$)`, "gu"))].at(
        -1,
    );
    if (opener === undefined) return link;
    const closed = new RegExp(`\\S${escaped}(?:[\\s.,;:!?)]|$)`, "u").test(
        before.slice(opener.index + opener[0].length),
    );
    return closed ? link : trimPunctuation(link.slice(0, -run.length));
}

interface ReasonLink {
    start: number;
    end: number;
    href: string;
    /** Set for a markdown link. */
    target?: string;
}

function reasonLinks(reason: string): ReasonLink[] {
    return Array.from(reason.matchAll(REASON_LINK), (match) => {
        const [ticked, angled, target, bare] = match.slice(1) as (string | undefined)[];
        const start = match.index;
        let link = ticked ?? angled ?? target ?? "";
        if (bare !== undefined) {
            const before = reason.slice(0, start);
            link = trimPunctuation(bare);
            for (
                let next = trimEmphasis(link, before);
                next !== link;
                next = trimEmphasis(link, before)
            ) {
                link = next;
            }
        }
        const end = start + (bare === undefined ? match[0].length : link.length);
        return { start, end, href: secretRequestPageUrl(link)?.href ?? link, target };
    });
}

interface SecretRequestLink {
    href: string;
    host: string;
}

function requestLink(url: string | undefined, links: ReasonLink[]): SecretRequestLink | null {
    const first = links.at(0)?.href;
    const raw = url ?? (links.every((link) => link.href === first) ? first : undefined);
    const page = raw === undefined ? null : secretRequestPageUrl(raw);
    return page === null ? null : { href: page.href, host: page.host };
}

/**
 * The link and the text around it, so the reason reads as one sentence. Matches
 * normalized destinations, but splits at the original spelling in the reason.
 */
export function secretRequestReasonParts(details: SecretRequestDetails): {
    before: string;
    link: SecretRequestLink | null;
    after: string;
} {
    const reason = details.reason.trim();
    const links = reasonLinks(reason);
    const link = requestLink(details.url, links);
    if (link === null) return { before: reason, link, after: "" };
    const span = links.find(({ href, end }) => href === link.href && !reason.startsWith("](", end));
    if (span === undefined) return { before: reason === "" ? "" : reason + " ", link, after: "" };
    const after = reason.slice(span.end);
    const before = reason.slice(0, span.start);
    if (span.target !== undefined) {
        const open = before.lastIndexOf("[");
        if (open !== -1) {
            const label = before.slice(open + 1);
            const prefix = before.slice(0, open);
            return label &&
                label.toLowerCase() !== link.host &&
                secretRequestPageUrl(label)?.href !== link.href
                ? { before: prefix + label + " (", link, after: ")" + after }
                : { before: prefix, link, after };
        }
    }
    return { before, link, after };
}

/** The message that brings an answer to the agent after its tool call has ended. */
export function secretAnswerMessage(request: SdkSecretRequestItem): string {
    const { id, label, status } = request;
    if (status !== "saved" && status !== "declined") {
        throw new Error(`A ${status} request has no answer to send.`);
    }
    const header = `[${REQUEST_SECRET_TOOL_NAME} ${id}] ${label}: ${status}`;
    if (status === "declined") {
        return `${header}\n${SECRET_DECLINED_GUIDE}`;
    }
    const files = request.files ?? {};
    const lines = secretRequestInputs(request)
        .filter(({ key }) => Object.hasOwn(files, key))
        .map(({ key }) => `${key}: \`${files[key]}\``);
    return [header, ...lines, SECRET_SAVED_GUIDE].join("\n");
}

const ANSWER_HEADER = new RegExp(
    `^\\[${REQUEST_SECRET_TOOL_NAME} ([^\\s\\]]+)\\] (.+): (saved|declined)(?:\\r?\\n|$)`,
);

/** The request a message from `secretAnswerMessage` answers, or null for any other text. */
export function readSecretAnswerMessage(
    text: string,
): { requestId: string; label: string; answer: "saved" | "declined" } | null {
    const match = ANSWER_HEADER.exec(text);
    if (!match) return null;
    const [, requestId, label, answer] = match;
    return { requestId, label, answer: answer === "saved" ? "saved" : "declined" };
}
