import { expect } from "bun:test";
import { createHtmlRenderLedger } from "../../html-render/render-ledger";
import type { SdkHtmlRender, SdkTurnItem } from "@taskflow/shared";
export function renderCases() {
    const ledger = createHtmlRenderLedger();
    const inputs = [1, 2, 3].map((n) => ({
        html: `<!doctype html><h1>${n}</h1>`,
        title: `page ${n}`,
        height: 120,
    }));
    const renders: SdkHtmlRender[] = inputs.map((input, n) => ({
        renderId: `page-${n}`,
        title: input.title,
        height: 120,
    }));
    inputs.forEach((input, n) =>
        ledger.record("session", { ...input, snapshotHash: `snapshot-${n}` }, renders[n]),
    );
    return {
        inputs,
        renders,
        htmlRenders: {
            take: (query: Parameters<typeof ledger.take>[1]) => ledger.take("session", query),
        },
    };
}
export async function checkRenderUpserts(
    cases: ReturnType<typeof renderCases>,
    emit: (id: string, input: unknown, output: string, failed?: boolean) => Promise<void>,
    latest: (id: string) => SdkTurnItem | undefined,
) {
    const { inputs, renders } = cases;
    await emit("b", inputs[1], "Shown");
    expect(latest("b")).toMatchObject({ htmlRender: renders[1] });
    await emit("b", inputs[1], "Shown again");
    expect(latest("b")).toMatchObject({ htmlRender: renders[1] });
    await emit("a", inputs[0], "Shown");
    expect(latest("a")).toMatchObject({ htmlRender: renders[0] });
    await emit("c", inputs[2], JSON.stringify({ htmlRender: renders[2] }), true);
    const failed = latest("c");
    expect(failed?.kind === "tool_call" ? failed.htmlRender : undefined).toBeUndefined();
    expect(cases.htmlRenders.take({ reportedRenderId: renders[2].renderId })).toBeNull();
}
