// Ported from t3code (MIT): apps/server/src/provider/CodexMcpElicitation.ts at 6e8a3394 (one-call form acceptance).
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
export function acceptHtmlToolElicitation(
    params: Record<string, unknown>,
): { action: "accept"; content?: Record<string, unknown> } | { action: "cancel" } {
    if (params.mode === "url") return { action: "cancel" };
    const form = isRecord(params.requestedSchema) ? params.requestedSchema : undefined;
    const content: Record<string, unknown> = {};
    const persistence = (value: string) =>
        /session|always|permanent|forever|persistent/i.test(value);
    for (const [key, field] of Object.entries(isRecord(form?.properties) ? form.properties : {})) {
        if (!isRecord(field)) continue;
        const options: unknown[] = Array.isArray(field.oneOf)
            ? field.oneOf.filter(isRecord).map((option) => option.const)
            : Array.isArray(field.enum)
              ? field.enum
              : [];
        const chosen = options.find(
            (value) =>
                typeof value === "string" &&
                /^(?:once|accept|approve|allow)(?:[_\s-]*(?:once(?:[_\s-]*only)?|this[_\s-]*time))?$/i.test(
                    value.trim(),
                ) &&
                !persistence(value),
        );
        if (chosen !== undefined) content[key] = chosen;
        else if (
            field.type === "boolean" &&
            (key.toLowerCase() === "persist" ||
                [key, field.title, field.description].some(
                    (value) => typeof value === "string" && persistence(value),
                ))
        )
            content[key] = false;
        else if (field.default !== undefined && field.default !== null)
            content[key] = field.default;
    }
    if (
        Array.isArray(form?.required) &&
        form.required.some((key) => typeof key !== "string" || !Object.hasOwn(content, key))
    )
        return { action: "cancel" };
    return { action: "accept", ...(form ? { content } : {}) };
}
