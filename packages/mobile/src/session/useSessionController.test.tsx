import type { SdkTransport } from "@taskflow/session-ui/core";
import { expect, test } from "bun:test";
import { useEffect } from "react";

import { act, createElement, createRoot } from "../lib/test-react";
import type { SessionActions } from "./SessionContexts";
import { useSessionController } from "./useSessionController";

test("an answer sent twice before a render goes out once", async () => {
    const answer = Promise.withResolvers<unknown>();
    let sent = 0;
    const transport: SdkTransport = {
        sendRequest: async <TRes,>() => {
            sent += 1;
            return (await answer.promise) as TRes;
        },
        subscribeEvents: () => () => {},
    };
    const shown: SessionActions[] = [];
    function Probe() {
        const { actions } = useSessionController("b1:s1", "s1", transport, false);
        useEffect(() => {
            shown.push(actions);
        }, [actions]);
        return null;
    }
    const respond = async () => shown.at(-1)?.respondInput("r1", { q: "yes" });
    const root = createRoot(document.createElement("div"));
    act(() => root.render(createElement(Probe)));
    await act(async () => {
        const both = [respond(), respond()];
        answer.resolve({});
        await Promise.all(both);
    });
    expect(sent).toBe(1);
    // It can be sent again once the first try is over.
    await act(respond);
    expect(sent).toBe(2);
    act(() => root.unmount());
});
