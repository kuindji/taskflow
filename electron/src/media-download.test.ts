import { describe, expect, test } from "bun:test";
import { downloadMediaUrl } from "./media-download";

const local = { id: "local", origin: "http://127.0.0.1:4100", token: "t", isLocal: true };
const ssh = { id: "ssh-box", origin: "http://127.0.0.1:52011", token: null, isLocal: false };

function sender() {
    const urls: string[] = [];
    return { urls, downloadURL: (url: string) => urls.push(url) };
}

describe("downloadMediaUrl", () => {
    test("downloads a media URL on an attached backend", () => {
        const target = sender();
        const url = "http://127.0.0.1:52011/api/media/abc.def/shot%20one.png";
        expect(downloadMediaUrl(url, [local, ssh], target)).toBe(true);
        expect(target.urls).toEqual([url]);
    });

    test("refuses an origin that is not attached", () => {
        const target = sender();
        for (const url of [
            "http://127.0.0.1:9999/api/media/abc/shot.png",
            "https://example.test/api/media/abc/shot.png",
            "http://localhost:4100/api/media/abc/shot.png",
        ]) {
            expect(downloadMediaUrl(url, [local, ssh], target)).toBe(false);
        }
        expect(target.urls).toEqual([]);
    });

    test("refuses a path outside /api/media/<token>/<name>", () => {
        const target = sender();
        for (const url of [
            "http://127.0.0.1:4100/api/flow/artifact/x",
            "http://127.0.0.1:4100/api/media/abc",
            "http://127.0.0.1:4100/api/media/upload/abc",
            "http://127.0.0.1:4100/api/media/abc/shot.png/extra",
            "http://127.0.0.1:4100/api/media//shot.png",
            "http://127.0.0.1:4100/api/media/a/../../projects",
            // Not a signer token, or a name the backend can't decode: its matcher refuses both.
            "http://127.0.0.1:4100/api/media/abc/shot.png",
            "http://127.0.0.1:4100/api/media/abc.def/shot%GG.png",
            "http://user:pw@127.0.0.1:4100/api/media/abc/shot.png",
            "file:///api/media/abc/shot.png",
            "not a url",
        ]) {
            expect(downloadMediaUrl(url, [local, ssh], target)).toBe(false);
        }
        expect(downloadMediaUrl(42, [local], target)).toBe(false);
        expect(target.urls).toEqual([]);
    });
});
