import { expect, test } from "bun:test";
import type { SdkTurnItem } from "@taskflow/shared";
import { chatImageKey, chatImages } from "./chat-images";

const base = { id: "row", turnId: "turn", createdAt: "" };

test("deduplication uses the backend working directory and keeps distinct file and URL identities", () => {
    const key = (path: string, cwd: string | null = "/repo", windows = false) => {
        const [image] = chatImages({ ...base, kind: "file_read", path, status: "completed" });
        return chatImageKey(image, cwd, windows);
    };
    expect(key("./sub/../shot.png")).toBe(key("/repo/shot.png"));
    expect(key("shot.png")).not.toBe(key("/other/shot.png"));
    expect(key("shot.png", null)).not.toBe(key("/repo/shot.png", null));
    expect(key("SHOT.png")).not.toBe(key("shot.png"));
    expect(key("a%20b.png")).not.toBe(key("a b.png"));
    expect(key("a\\b.png")).not.toBe(key("a/b.png"));
    expect(key("sub/shot.png", "C:\\Repo", true)).toBe(
        key("c:\\repo\\sub\\SHOT.png", "C:\\Repo", true),
    );
    const [web] = chatImages({
        ...base,
        kind: "assistant_message",
        text: "![](https://example.test/shot.png)",
        streaming: false,
    });
    expect(chatImageKey(web, "/repo", false)).toBe(web.key);
});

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
