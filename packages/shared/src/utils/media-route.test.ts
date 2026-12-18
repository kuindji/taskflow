import { describe, expect, test } from "bun:test";
import { matchMediaRoute } from "./media-route";

const TOKEN = "eyJ2IjoxfQ.c2lnbmF0dXJl";

describe("matchMediaRoute", () => {
    test("GET and HEAD on /api/media/<token>/<name> are reads with the decoded name", () => {
        for (const method of ["GET", "HEAD"]) {
            expect(matchMediaRoute(method, `/api/media/${TOKEN}/a%20b%23%C3%A9.png`)).toEqual({
                kind: "read",
                token: TOKEN,
                name: "a b#é.png",
            });
        }
    });

    test("POST and OPTIONS on /api/media/upload/<token> are upload and preflight", () => {
        expect(matchMediaRoute("POST", `/api/media/upload/${TOKEN}`)).toEqual({
            kind: "upload",
            token: TOKEN,
        });
        expect(matchMediaRoute("OPTIONS", `/api/media/upload/${TOKEN}`)).toEqual({
            kind: "preflight",
            token: TOKEN,
        });
    });

    test("anything else is not a media route", () => {
        const misses: [string, string][] = [
            ["POST", `/api/media/${TOKEN}/a.png`],
            ["PUT", `/api/media/${TOKEN}/a.png`],
            ["OPTIONS", `/api/media/${TOKEN}/a.png`],
            ["GET", `/api/media/upload/${TOKEN}`],
            ["DELETE", `/api/media/upload/${TOKEN}`],
            ["GET", `/api/media/${TOKEN}/a.png/extra`],
            ["GET", `/api/media/${TOKEN}`],
            ["GET", `/api/media/${TOKEN}/`],
            ["GET", "/api/media/x"],
            ["GET", "/api/media/not-a-token/a.png"],
            ["GET", "/api/media/a.b.c/a.png"],
            ["GET", `/api/media/${TOKEN}/%E0%A4%A.png`],
            ["GET", `/api/media/${TOKEN}/shot%GG.png`],
            ["POST", `/api/media/upload/${TOKEN}/extra`],
            ["POST", "/api/media/upload/x"],
            ["GET", `/api/mediax/${TOKEN}/a.png`],
        ];
        for (const [method, path] of misses) {
            expect(matchMediaRoute(method, path)).toBeNull();
        }
    });
});
