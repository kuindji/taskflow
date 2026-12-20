import { expect, test } from "bun:test";
import { acceptHtmlToolElicitation } from "../codex-mcp-elicitation";
test("one-call forms use approval options, defaults and false persistence", () => {
    expect(
        acceptHtmlToolElicitation({
            mode: "form",
            requestedSchema: {
                properties: {
                    decision: { oneOf: [{ const: "always" }, { const: "allow_once" }] },
                    persist: { type: "boolean" },
                    extra: { default: 3 },
                },
                required: ["decision", "persist", "extra"],
            },
        }),
    ).toEqual({ action: "accept", content: { decision: "allow_once", persist: false, extra: 3 } });
});
test("URL requests and unfillable required fields cancel", () => {
    expect(acceptHtmlToolElicitation({ mode: "url" })).toEqual({ action: "cancel" });
    expect(
        acceptHtmlToolElicitation({ mode: "form", requestedSchema: { required: ["unknown"] } }),
    ).toEqual({ action: "cancel" });
});
