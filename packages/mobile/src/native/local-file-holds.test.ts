import { describe, expect, test } from "bun:test";

import { createLocalFileHolds } from "./local-file-holds";

function setup() {
    const deleted: string[] = [];
    const holds = createLocalFileHolds({ deleteFile: (uri) => deleted.push(uri) });
    return { holds, deleted };
}

describe("local file holds", () => {
    test("discarding an unheld file deletes it at once", () => {
        const { holds, deleted } = setup();
        holds.discard("file:///a.jpg");
        expect(deleted).toEqual(["file:///a.jpg"]);
    });

    test("a held file is deleted when its last hold is released", () => {
        const { holds, deleted } = setup();
        const first = holds.hold("file:///a.jpg");
        const second = holds.hold("file:///a.jpg");
        holds.discard("file:///a.jpg");
        expect(deleted).toEqual([]);
        first();
        expect(deleted).toEqual([]);
        second();
        expect(deleted).toEqual(["file:///a.jpg"]);
    });

    test("releasing without a discard deletes nothing; release is idempotent", () => {
        const { holds, deleted } = setup();
        const release = holds.hold("file:///a.jpg");
        const other = holds.hold("file:///a.jpg");
        release();
        release();
        holds.discard("file:///a.jpg");
        expect(deleted).toEqual([]);
        other();
        expect(deleted).toEqual(["file:///a.jpg"]);
    });

    test("holding a discarded but still held file keeps it until that hold goes too", () => {
        const { holds, deleted } = setup();
        const first = holds.hold("file:///a.jpg");
        holds.discard("file:///a.jpg");
        const late = holds.hold("file:///a.jpg");
        first();
        expect(deleted).toEqual([]);
        late();
        expect(deleted).toEqual(["file:///a.jpg"]);
    });

    test("discarding a held file twice deletes it once", () => {
        const { holds, deleted } = setup();
        const release = holds.hold("file:///a.jpg");
        holds.discard("file:///a.jpg");
        holds.discard("file:///a.jpg");
        release();
        expect(deleted).toEqual(["file:///a.jpg"]);
    });
});
