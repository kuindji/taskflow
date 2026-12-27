import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { ApiRouter, type ApiRequestContext } from "../../src/api/router";
import { registerMobileRoutes } from "../../src/api/routes/mobile-routes";
import type { MobileAuthService } from "../../src/services/mobile-auth";

const PHONE: ApiRequestContext = { principal: "mobile", mobileSessionId: "pairing-1" };
const ANSWER = { sessionId: "s1", requestId: "r1", decision: "allow_once" };

describe("POST /api/mobile/requests/answer", () => {
    let router: ApiRouter;
    /** Requests that can be answered by button. */
    let open: Set<string>;
    let answers: unknown[][];
    let refusal: Error | null;

    beforeEach(() => {
        router = new ApiRouter();
        open = new Set(["s1:r1"]);
        answers = [];
        refusal = null;
        registerMobileRoutes({
            apiRouter: router,
            mobileAuth: {} as MobileAuthService,
            chats: {
                isAnswerableByButton: (sessionId, requestId) =>
                    open.has(`${sessionId}:${requestId}`),
                respondRequest: async (sessionId, payload, ctx) => {
                    if (refusal) throw refusal;
                    open.delete(`${sessionId}:${payload.requestId}`);
                    answers.push([sessionId, payload, ctx]);
                },
            },
        });
    });

    async function post(body: unknown, ctx: ApiRequestContext = PHONE) {
        const res = await router.handle(
            new Request("http://localhost/api/mobile/requests/answer", {
                method: "POST",
                body: typeof body === "string" ? body : JSON.stringify(body),
            }),
            ctx,
        );
        if (!res) throw new Error("no such route");
        return { status: res.status, body: await res.text() };
    }

    test.each(["allow_once", "deny"])(
        "%s reaches the agent as this phone's answer",
        async (decision) => {
            expect((await post({ ...ANSWER, decision })).status).toBe(200);
            expect(answers).toEqual([
                [
                    "s1",
                    { requestId: "r1", decision },
                    {
                        clientId: "push:pairing-1",
                        principal: "mobile",
                        mobileSessionId: "pairing-1",
                    },
                ],
            ]);
        },
    );

    test("anything but the two buttons is refused", async () => {
        for (const body of [
            "not json",
            null,
            [],
            {},
            { ...ANSWER, decision: "allow_session" },
            { ...ANSWER, decision: "allow_always" },
            { ...ANSWER, decision: undefined },
            { ...ANSWER, requestId: 1 },
            { ...ANSWER, sessionId: undefined },
        ]) {
            expect((await post(body)).status).toBe(400);
        }
        expect(answers).toEqual([]);
    });

    test("only a paired phone may answer", async () => {
        expect((await post(ANSWER, { principal: "local" })).status).toBe(403);
        expect((await post(ANSWER, { principal: "mobile-public" })).status).toBe(403);
        expect(answers).toEqual([]);
    });

    test("a request that takes no button, such as a question, stays untouched", async () => {
        expect((await post({ ...ANSWER, requestId: "question" })).status).toBe(409);
        expect(answers).toEqual([]);
    });

    test("pressed twice, it answers once", async () => {
        const both = await Promise.all([post(ANSWER), post(ANSWER)]);
        expect(both.map(({ status }) => status).sort()).toEqual([200, 409]);
        expect(answers).toHaveLength(1);
    });

    test("a refusal doesn't pass the internal error on", async () => {
        const warn = spyOn(console, "warn").mockImplementation(() => {});
        refusal = new Error("internal detail");
        const { status, body } = await post(ANSWER);
        warn.mockRestore();
        expect(status).toBe(409);
        expect(body).not.toContain("internal detail");
    });
});
