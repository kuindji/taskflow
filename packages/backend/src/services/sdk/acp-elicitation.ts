// Adapted from t3code (MIT, https://github.com/pingdotgg/t3code, 33ee8713): packages/provider-acp/src/server/elicitationForm.ts
import type { SdkUserInputOption, SdkUserInputQuestion } from "@taskflow/shared";

export type AcpElicitationContentValue = string | number | boolean | string[];

export type AcpElicitationResponse =
    | { action: "accept"; content: Record<string, AcpElicitationContentValue> }
    | { action: "decline" }
    | { action: "cancel" };

type TextStringFormat = "email" | "uri" | "date" | "date-time";

type Field =
    | {
          readonly kind: "text";
          readonly allowsEmpty: boolean;
          readonly minLength?: number;
          readonly maxLength?: number;
          readonly pattern?: RegExp;
          readonly format?: TextStringFormat;
      }
    | {
          readonly kind: "number";
          readonly integer: boolean;
          readonly minimum?: number;
          readonly maximum?: number;
          readonly exclusiveMinimum?: number;
          readonly exclusiveMaximum?: number;
          readonly multipleOf?: number;
      }
    | { readonly kind: "boolean" }
    | { readonly kind: "choice"; readonly values: ReadonlySet<string> }
    | {
          readonly kind: "multiChoice";
          readonly values: ReadonlySet<string>;
          readonly minItems: number;
          readonly maxItems: number;
      };

export interface ParsedAcpElicitationForm {
    readonly questions: SdkUserInputQuestion[];
    /**
     * Coerces and validates answers against the form schema.
     * Returns `undefined` when a required field is missing or invalid.
     */
    readonly content: (
        answers: Record<string, string | string[]>,
    ) => Record<string, AcpElicitationContentValue> | undefined;
}

function unknownRecord(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined;
}

function nonEmptyTrimmed(value: unknown): string | undefined {
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function optionValue(option: SdkUserInputOption): string {
    return option.value ?? option.label;
}

function hasDistinctLabels(options: readonly SdkUserInputOption[]): boolean {
    return new Set(options.map((opt) => opt.label)).size === options.length;
}

function quotedLabel(option: SdkUserInputOption): SdkUserInputOption {
    const label = JSON.stringify(optionValue(option));
    const description = option.description === option.label ? label : option.description;
    return { ...option, label, ...(description !== undefined ? { description } : {}) };
}

function distinctLabels(options: SdkUserInputOption[]): SdkUserInputOption[] {
    if (hasDistinctLabels(options)) return options;
    const counts = new Map<string, number>();
    for (const { label } of options) counts.set(label, (counts.get(label) ?? 0) + 1);
    const relabeled = options.map((opt) => (counts.get(opt.label) === 1 ? opt : quotedLabel(opt)));
    return hasDistinctLabels(relabeled) ? relabeled : options.map(quotedLabel);
}

function choiceOptions(
    entries: unknown,
    toOption: (entry: unknown) => SdkUserInputOption | undefined,
): SdkUserInputOption[] | undefined {
    if (!Array.isArray(entries) || entries.length === 0) return undefined;
    const mapped: SdkUserInputOption[] = [];
    for (const entry of entries) {
        const opt = toOption(entry);
        if (opt === undefined) return undefined;
        mapped.push(opt);
    }
    return distinctLabels(mapped);
}

function enumOptions(entries: unknown): SdkUserInputOption[] | undefined {
    if (
        !Array.isArray(entries) ||
        entries.length === 0 ||
        !entries.every((value): value is string => typeof value === "string")
    ) {
        return undefined;
    }
    const counts = new Map<string, number>();
    for (const value of entries) counts.set(value.trim(), (counts.get(value.trim()) ?? 0) + 1);
    const options: SdkUserInputOption[] = entries.map((value) => {
        const plain = value.trim();
        const label = plain !== "" && counts.get(plain) === 1 ? plain : JSON.stringify(value);
        return { label, description: label, value };
    });
    return hasDistinctLabels(options)
        ? options
        : options.map((opt) => {
              const label = JSON.stringify(optionValue(opt));
              return { label, description: label, value: optionValue(opt) };
          });
}

function titledOption(entry: unknown): SdkUserInputOption | undefined {
    const option = unknownRecord(entry);
    if (typeof option?.const !== "string") return undefined;
    const label =
        nonEmptyTrimmed(option.title) ??
        nonEmptyTrimmed(option.const) ??
        JSON.stringify(option.const);
    return {
        label,
        description: nonEmptyTrimmed(option.description) ?? label,
        value: option.const,
    };
}

function parseField(
    property: Readonly<Record<string, unknown>>,
): { readonly field: Field; readonly options: SdkUserInputOption[] } | undefined {
    switch (property.type) {
        case "string": {
            if ((property.enum ?? property.oneOf ?? undefined) === undefined) {
                const minLength =
                    typeof property.minLength === "number" && Number.isFinite(property.minLength)
                        ? property.minLength
                        : undefined;
                const maxLength =
                    typeof property.maxLength === "number" && Number.isFinite(property.maxLength)
                        ? property.maxLength
                        : undefined;
                let pattern: RegExp | undefined;
                if (typeof property.pattern === "string" && property.pattern.length > 0) {
                    try {
                        pattern = new RegExp(property.pattern, "u");
                    } catch {
                        return undefined;
                    }
                }
                const rawFormat = property.format;
                const format: TextStringFormat | undefined =
                    rawFormat === "email" ||
                    rawFormat === "uri" ||
                    rawFormat === "date" ||
                    rawFormat === "date-time"
                        ? rawFormat
                        : undefined;
                const allowsEmpty =
                    format === undefined && !(minLength !== undefined && minLength > 0);
                return {
                    field: {
                        kind: "text",
                        allowsEmpty,
                        ...(minLength !== undefined ? { minLength } : {}),
                        ...(maxLength !== undefined ? { maxLength } : {}),
                        ...(pattern !== undefined ? { pattern } : {}),
                        ...(format !== undefined ? { format } : {}),
                    },
                    options: [],
                };
            }
            const options = Array.isArray(property.oneOf)
                ? choiceOptions(property.oneOf, titledOption)
                : enumOptions(property.enum);
            return options === undefined
                ? undefined
                : {
                      field: { kind: "choice", values: new Set(options.map(optionValue)) },
                      options,
                  };
        }
        case "array": {
            const items = unknownRecord(property.items);
            const options =
                items?.type === "string"
                    ? enumOptions(items.enum)
                    : items !== undefined && items.type === undefined
                      ? choiceOptions(items.anyOf, titledOption)
                      : undefined;
            if (options === undefined) return undefined;
            const values = new Set(options.map(optionValue));
            const minItems = typeof property.minItems === "number" ? property.minItems : 0;
            const maxItems = typeof property.maxItems === "number" ? property.maxItems : Infinity;
            if (maxItems === 0 || minItems > maxItems || minItems > values.size) return undefined;
            return { field: { kind: "multiChoice", values, minItems, maxItems }, options };
        }
        case "boolean":
            return {
                field: { kind: "boolean" },
                options: [
                    { label: "Yes", description: "true", value: "true" },
                    { label: "No", description: "false", value: "false" },
                ],
            };
        case "number":
        case "integer": {
            const finiteNum = (val: unknown): number | undefined =>
                typeof val === "number" && Number.isFinite(val) ? val : undefined;
            const minimum = finiteNum(property.minimum);
            const maximum = finiteNum(property.maximum);
            const exclusiveMinimum = finiteNum(property.exclusiveMinimum);
            const exclusiveMaximum = finiteNum(property.exclusiveMaximum);
            const multipleOf = finiteNum(property.multipleOf);
            if (multipleOf !== undefined && multipleOf <= 0) return undefined;
            return {
                field: {
                    kind: "number",
                    integer: property.type === "integer",
                    ...(minimum !== undefined ? { minimum } : {}),
                    ...(maximum !== undefined ? { maximum } : {}),
                    ...(exclusiveMinimum !== undefined ? { exclusiveMinimum } : {}),
                    ...(exclusiveMaximum !== undefined ? { exclusiveMaximum } : {}),
                    ...(multipleOf !== undefined ? { multipleOf } : {}),
                },
                options: [],
            };
        }
        default:
            return undefined;
    }
}

const EMAIL_FORMAT_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_FORMAT_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME_FORMAT_RE =
    /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/;

function isValidCalendarDate(year: number, month: number, day: number): boolean {
    if (month < 1 || month > 12 || day < 1 || day > 31) return false;
    const dt = new Date(Date.UTC(year, month - 1, day));
    return (
        dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day
    );
}

function matchesTextFormat(value: string, format: TextStringFormat): boolean {
    switch (format) {
        case "email":
            return EMAIL_FORMAT_RE.test(value);
        case "uri":
            try {
                const parsed = new URL(value);
                return parsed.protocol.length > 1;
            } catch {
                return false;
            }
        case "date": {
            const match = DATE_FORMAT_RE.exec(value);
            if (!match) return false;
            return isValidCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]));
        }
        case "date-time": {
            const match = DATE_TIME_FORMAT_RE.exec(value);
            if (!match) return false;
            if (!isValidCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]))) {
                return false;
            }
            const hour = Number(match[4]);
            const minute = Number(match[5]);
            const second = Number(match[6]);
            if (hour > 23 || minute > 59 || second > 59) return false;
            if (match[7] !== undefined) {
                const offHour = Number(match[8]);
                const offMin = Number(match[9]);
                if (offHour > 23 || offMin > 59) return false;
            }
            return true;
        }
    }
}

function typedAnswer(
    field: Field,
    answer: string | string[],
): AcpElicitationContentValue | undefined {
    switch (field.kind) {
        case "text": {
            const str = Array.isArray(answer) ? answer[0] : answer;
            if (typeof str !== "string") return undefined;
            if (str === "" && !field.allowsEmpty) return undefined;
            if (field.minLength !== undefined || field.maxLength !== undefined) {
                const codePointLength = Array.from(str).length;
                if (field.minLength !== undefined && codePointLength < field.minLength) {
                    return undefined;
                }
                if (field.maxLength !== undefined && codePointLength > field.maxLength) {
                    return undefined;
                }
            }
            if (field.pattern !== undefined && !field.pattern.test(str)) return undefined;
            if (field.format !== undefined && !matchesTextFormat(str, field.format)) {
                return undefined;
            }
            return str;
        }
        case "boolean": {
            const str = Array.isArray(answer) ? answer[0] : answer;
            return str === "true" ? true : str === "false" ? false : undefined;
        }
        case "number": {
            const str = Array.isArray(answer) ? answer[0] : answer;
            const parsed =
                typeof str === "string" && str.trim().length > 0 ? Number(str.trim()) : Number.NaN;
            if (!Number.isFinite(parsed)) return undefined;
            if (field.integer && !Number.isInteger(parsed)) return undefined;
            if (field.minimum !== undefined && parsed < field.minimum) return undefined;
            if (field.maximum !== undefined && parsed > field.maximum) return undefined;
            if (field.exclusiveMinimum !== undefined && parsed <= field.exclusiveMinimum) {
                return undefined;
            }
            if (field.exclusiveMaximum !== undefined && parsed >= field.exclusiveMaximum) {
                return undefined;
            }
            if (field.multipleOf !== undefined) {
                const quotient = parsed / field.multipleOf;
                if (Math.abs(quotient - Math.round(quotient)) > 1e-9) return undefined;
            }
            return parsed;
        }
        case "choice": {
            const str = Array.isArray(answer) ? answer[0] : answer;
            return typeof str === "string" && field.values.has(str) ? str : undefined;
        }
        case "multiChoice": {
            const arr = Array.isArray(answer) ? answer : answer === "" ? [] : [answer];
            if (arr.some((entry) => typeof entry !== "string" || !field.values.has(entry))) {
                return undefined;
            }
            const selected = [...new Set(arr)];
            return selected.length >= field.minItems && selected.length <= field.maxItems
                ? selected
                : undefined;
        }
    }
}

function requiredIds(schema: Readonly<Record<string, unknown>> | undefined): ReadonlySet<string> {
    return new Set(
        Array.isArray(schema?.required)
            ? schema.required.filter((key): key is string => typeof key === "string")
            : [],
    );
}

/**
 * Parses an ACP `elicitation/create` form schema into Taskflow `SdkUserInputQuestion[]` plus a
 * typed answer serializer. Returns `undefined` for unsupported schemas so the caller declines.
 */
export function parseAcpElicitationForm(
    requestedSchema: unknown,
    message: string,
): ParsedAcpElicitationForm | undefined {
    const schema = unknownRecord(requestedSchema);
    const properties = unknownRecord(schema?.properties);
    if (!properties) return undefined;
    const required = requiredIds(schema);
    const fields = new Map<string, Field>();
    const parsedFields: Array<{
        readonly id: string;
        readonly property: Readonly<Record<string, unknown>>;
        readonly options: SdkUserInputOption[];
    }> = [];

    for (const [id, value] of Object.entries(properties)) {
        const property = unknownRecord(value);
        const parsed = property === undefined ? undefined : parseField(property);
        if (property === undefined || parsed === undefined || nonEmptyTrimmed(id) !== id) {
            return undefined;
        }
        fields.set(id, parsed.field);
        parsedFields.push({ id, property, options: parsed.options });
    }
    if (parsedFields.length === 0) return undefined;

    // Fold optional `<id>__other` or `<id>_other` free-text companion fields into their choice question.
    const companions = new Map<string, string>();
    for (const [id, field] of fields) {
        if (field.kind !== "choice" || required.has(id)) continue;
        const companionId = [`${id}__other`, `${id}_other`].find(
            (candidate) => fields.get(candidate)?.kind === "text" && !required.has(candidate),
        );
        if (companionId !== undefined) {
            companions.set(id, companionId);
        }
    }
    const folded = new Set(companions.values());

    const questions: SdkUserInputQuestion[] = [];
    for (const { id, property, options } of parsedFields) {
        if (folded.has(id)) continue;
        const field = fields.get(id);
        const kind = field?.kind;
        const allowFreeText = kind === "text" || kind === "number" || companions.has(id);
        const allowEmpty =
            (field?.kind === "text" && field.allowsEmpty) ||
            (field?.kind === "multiChoice" && field.minItems === 0);
        questions.push({
            id,
            header: nonEmptyTrimmed(property.title) ?? `Question ${questions.length + 1}`,
            question: nonEmptyTrimmed(property.description) ?? (message.trim() || id),
            ...(options.length > 0 ? { options } : {}),
            ...(kind === "multiChoice" ? { multiSelect: true } : { multiSelect: false }),
            allowFreeText,
            required: required.has(id),
            ...(allowEmpty ? { allowEmpty: true } : {}),
        });
    }

    return {
        questions,
        content: (answers) => {
            const entries: Array<[string, AcpElicitationContentValue]> = [];
            for (const [id, field] of fields) {
                if (folded.has(id)) continue;
                const answer = Object.hasOwn(answers, id) ? answers[id] : undefined;
                const hasSuppliedValue =
                    answer !== undefined &&
                    !(typeof answer === "string" && answer === "") &&
                    !(Array.isArray(answer) && answer.length === 0);
                const typed = answer === undefined ? undefined : typedAnswer(field, answer);
                const companionId = companions.get(id);
                const companion = companionId === undefined ? undefined : fields.get(companionId);
                if (typed !== undefined) {
                    entries.push([id, typed]);
                } else if (
                    companionId !== undefined &&
                    companion !== undefined &&
                    answer !== undefined
                ) {
                    const companionAnswer = typedAnswer(companion, answer);
                    if (companionAnswer !== undefined) {
                        entries.push([companionId, companionAnswer]);
                    } else if (required.has(id) || hasSuppliedValue) {
                        return undefined;
                    }
                } else if (required.has(id) || hasSuppliedValue) {
                    return undefined;
                }
            }
            return Object.fromEntries(entries);
        },
    };
}
