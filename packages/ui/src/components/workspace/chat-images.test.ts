import { expect, test } from "bun:test";
import type { SdkTurnItem } from "@taskflow/shared";
import { chatImages } from "./chat-images";

const base = { id: "row", turnId: "turn", createdAt: "" };

test("the gallery includes attachments, completed reads, tool outputs, plans, embeds, local links and generated images", () => {
    const rows: SdkTurnItem[] = [
        {
            ...base,
            kind: "user_message",
            text: "![not markdown](plain.png)",
            attachments: [{ id: "att", name: "photo.jpg", mimeType: "image/jpeg", sizeBytes: 12 }],
        },
        { ...base, kind: "file_read", path: "/tmp/image.webp", status: "completed" },
        {
            ...base,
            kind: "tool_call",
            toolName: "screenshot",
            status: "completed",
            outputImages: [{ index: 1, mimeType: "image/png", sizeBytes: 42 }],
        },
        {
            ...base,
            kind: "proposed_plan",
            markdown: "![diagram](diagram.svg)",
            status: "proposed",
            streaming: false,
        },
        {
            ...base,
            kind: "assistant_message",
            streaming: false,
            text: "![embed](https://example.test/embed.png) [local][ref] [web](https://example.test/link.png) ![movie](movie.mp4) `![code](code.png)`\n\n[ref]: file:///tmp/linked%20image.png",
            generatedImages: [{ path: "/tmp/output.png" }],
        },
    ];
    expect(rows.flatMap(chatImages).map((image) => image.name)).toEqual([
        "photo.jpg",
        "image.webp",
        "image-2.png",
        "diagram.svg",
        "embed.png",
        "linked image.png",
        "output.png",
    ]);
    for (const status of ["running", "failed"] as const) {
        expect(chatImages({ ...base, kind: "file_read", path: "unfinished.png", status })).toEqual(
            [],
        );
    }
});
