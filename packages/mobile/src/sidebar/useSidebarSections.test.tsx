import { afterEach, expect, test } from "bun:test";
import { useMobileStore } from "@taskflow/mobile-core";
import { makeSdkSessionKey, useSdkSessionStore } from "@taskflow/session-ui/core";

import { ConnectionContext, type ConnectionContextValue } from "../connection/useConnection";
import { buildAttentionList, type AttentionRow } from "../lib/attention-list";
import { makeProject, makeSession } from "../lib/sidebar-test-fixtures";
import { act, createRoot } from "../lib/test-react";
import { useMasterWorkspace, useSidebarSections } from "./useSidebarSections";

const SINCE = "2026-12-24T10:00:00.000Z";

function Rows() {
    return <>{JSON.stringify(buildAttentionList(useSidebarSections(), useMasterWorkspace()))}</>;
}

const container = document.createElement("div");
const root = createRoot(container);
const rows = () => JSON.parse(container.textContent ?? "") as AttentionRow[];
const connection = { backendId: "mobile:m-1:2" } as unknown as ConnectionContextValue;
const setSince = (backendId: string, sessionId: string, since: string | null) =>
    act(() =>
        useSdkSessionStore
            .getState()
            .setUnsentSince(makeSdkSessionKey(backendId, sessionId), since),
    );

afterEach(() => {
    act(() => root.unmount());
    useMobileStore.getState().reset();
    useSdkSessionStore.setState({ unsentSinceBySession: {} });
});

test("this connection's unsent answers are listed for as long as the backend says", () => {
    const chat = (id: string) => makeSession({ id, type: "claude", mode: "sdk" });
    useMobileStore.setState({
        projects: [makeProject({ id: "p1", name: "Taskflow", sessions: [chat("a"), chat("b")] })],
        tasks: [],
        masterSessions: [chat("in-master")],
    });
    act(() =>
        root.render(
            <ConnectionContext.Provider value={connection}>
                <Rows />
            </ConnectionContext.Provider>,
        ),
    );
    expect(rows()).toEqual([]);
    setSince("mobile:m-1:2", "a", SINCE);
    setSince("mobile:m-1:2", "in-master", SINCE);
    // Of the connection before.
    setSince("mobile:m-1:1", "b", SINCE);
    expect(rows().map(({ sessionId, attention }) => [sessionId, attention])).toEqual([
        ["a", { reason: "unsent", since: SINCE }],
        ["in-master", { reason: "unsent", since: SINCE }],
    ]);
    setSince("mobile:m-1:2", "a", null);
    expect(rows().map(({ sessionId }) => sessionId)).toEqual(["in-master"]);
});
