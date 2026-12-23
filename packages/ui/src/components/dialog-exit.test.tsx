import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { act, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MSG, type AgentAccount, type Notification, type Project } from "@taskflow/shared";
import type { Scoped } from "@/lib/backend-scope";
import { finishGhosts, stubGhostAnimation } from "@/lib/test-exit-ghost";
import { useBackendStore } from "@/stores/backend-store";
import { alert, confirm, useDialogStore } from "@/stores/dialog-store";
import { useNotificationStore } from "@/stores/notification-store";
import { DialogHost } from "./DialogHost";
import { AgentAccountsSection } from "./settings/sections/AgentAccountsSection";
import { ConnectBackendDialog } from "./sidebar/ConnectBackendDialog";
import { NewProjectDialog } from "./sidebar/NewProjectDialog";
import NotificationPopover from "./sidebar/NotificationPopover";

/**
 * A dialog closes with one more render, and a copy of the result fades out. So whatever it
 * shows must outlast the state that opened it.
 */

// Monaco's document-level listeners throw on synthetic clicks.
await mock.module("@/components/ui/monaco-editor-dialog", () => ({
    MonacoEditorDialog: () => null,
}));

const { NewTaskDialog } = await import("./sidebar/NewTaskDialog");
const { CommitDialogBody } = await import("./workspace/CommitDialog");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let restoreStyles: () => void;
let root: Root;

beforeEach(() => {
    restoreStyles = stubGhostAnimation();
    const container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(async () => {
    finishGhosts();
    await act(async () => root.unmount());
    finishGhosts();
    restoreStyles();
    document.body.replaceChildren();
});

/** The fading copy of a dialog, not of its backdrop. */
function ghost(): HTMLElement {
    const el = document.querySelector<HTMLElement>("[data-exit-ghost][role]");
    if (!el) throw new Error("no fading copy");
    return el;
}

function live(): HTMLElement {
    const el = document.querySelector<HTMLElement>("[role$=dialog]:not([data-exit-ghost])");
    if (!el) throw new Error("no open dialog");
    return el;
}

async function render(node: ReactNode): Promise<void> {
    await act(async () => root.render(node));
}

async function click(label: string): Promise<void> {
    const button = [...live().querySelectorAll("button")].find((el) => el.textContent === label);
    if (!button) throw new Error(`no ${label} button`);
    await act(async () => button.click());
}

type Field = HTMLInputElement | HTMLTextAreaElement;

function fieldValues(dialog: HTMLElement): string[] {
    return [...dialog.querySelectorAll<Field>("input, textarea")]
        .filter((field) => field.type !== "checkbox" && !field.ariaHidden)
        .map((field) => field.value);
}

async function type(id: string, value: string): Promise<void> {
    const field = document.getElementById(id);
    if (!field) throw new Error(`no #${id}`);
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set;
    await act(async () => {
        setter?.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
    });
}

/** Keeps a dialog's `open` the way its owner does, with a button to open it again. */
function Toggled({
    children,
}: {
    children: (open: boolean, set: (v: boolean) => void) => ReactNode;
}) {
    const [open, setOpen] = useState(true);
    return (
        <>
            <button type="button" id="reopen" onClick={() => setOpen(true)} />
            {children(open, setOpen)}
        </>
    );
}

async function reopen(): Promise<void> {
    finishGhosts();
    await act(async () => document.getElementById("reopen")?.click());
}

const project: Scoped<Project> = {
    id: "web",
    name: "web",
    path: "/tmp/web",
    sessions: [],
    attributes: [],
    createdAt: "2026-08-31T00:00:00.000Z",
    backendId: "local",
};

test("a dismissed alert keeps its text while it fades", async () => {
    await render(<DialogHost />);
    await act(
        async () => void alert({ title: "Forked", description: "All done.", confirmLabel: "Fine" }),
    );
    await click("Fine");
    expect(ghost().textContent).toBe("ForkedAll done.Fine");
    expect(useDialogStore.getState().title).toBe("");
});

test("a cancelled confirm keeps its text and both buttons", async () => {
    await render(<DialogHost />);
    let answer: boolean | undefined;
    await act(async () => {
        void confirm({
            title: "Delete it?",
            description: "For good.",
            confirmLabel: "Delete",
            cancelLabel: "Keep",
            variant: "destructive",
        }).then((value) => (answer = value));
    });
    await click("Keep");
    expect(ghost().textContent).toBe("Delete it?For good.KeepDelete");
    expect(ghost().querySelector("[data-variant=destructive]")).not.toBeNull();
    expect(answer).toBe(false);
});

test("a confirm raised right after another shows its own text and answers for itself", async () => {
    await render(<DialogHost />);
    const answers: boolean[] = [];
    await act(async () => {
        void confirm({ title: "First", description: "one" }).then((first) => {
            answers.push(first);
            void confirm({ title: "Second", description: "two" }).then((v) => answers.push(v));
        });
    });
    await click("Confirm");
    expect(ghost().textContent).toBe("FirstoneCancelConfirm");
    expect(live().textContent).toBe("SecondtwoCancelConfirm");
    finishGhosts();
    await click("Cancel");
    expect(ghost().textContent).toContain("Second");
    expect(answers).toEqual([true, false]);
});

test("a closed notification keeps its text", async () => {
    const notification: Scoped<Notification> = {
        id: "n1",
        projectId: "web",
        sessionId: "s1",
        message: "Build finished",
        read: true,
        createdAt: new Date().toISOString(),
        backendId: "local",
    };
    useNotificationStore.setState({ notifications: [notification], selectedNotificationId: "n1" });
    await render(
        <NotificationPopover open={false} onOpenChange={() => {}} onNavigate={() => {}}>
            <button type="button">Bell</button>
        </NotificationPopover>,
    );
    const shown = live().textContent;
    expect(shown).toContain("Build finished");
    await click("Close");
    expect(ghost().textContent).toBe(shown);
    useNotificationStore.setState({ notifications: [], selectedNotificationId: null });
});

test("New Task keeps what was typed while it fades, and reopens empty", async () => {
    await render(
        <Toggled>
            {(open, setOpen) => (
                <NewTaskDialog
                    open={open}
                    onOpenChange={setOpen}
                    projects={[project]}
                    flowsFor={() => []}
                    defaultProjectId="web"
                    onSubmit={async () => {}}
                />
            )}
        </Toggled>,
    );
    await type("new-task-title", "Checkout");
    await type("new-task-description", "Rip out the modal.");
    const typed = fieldValues(live());
    expect(typed).toContain("Checkout");
    expect(typed).toContain("Rip out the modal.");
    await click("Cancel");
    expect(fieldValues(ghost())).toEqual(typed);
    await reopen();
    expect(fieldValues(live()).join("")).not.toContain("Checkout");
    expect(fieldValues(live()).join("")).not.toContain("Rip out");
});

test("a created task's form keeps its text while it fades, and reopens empty", async () => {
    await render(
        <Toggled>
            {(open, setOpen) => (
                <NewTaskDialog
                    open={open}
                    onOpenChange={setOpen}
                    projects={[project]}
                    flowsFor={() => []}
                    defaultProjectId="web"
                    onSubmit={async () => {}}
                />
            )}
        </Toggled>,
    );
    await type("new-task-description", "Rip out the modal.");
    await click("Create Task");
    expect(fieldValues(ghost())).toContain("Rip out the modal.");
    await reopen();
    expect(fieldValues(live())).not.toContain("Rip out the modal.");
});

test("a closed subtask form doesn't turn into a task form", async () => {
    await render(
        <Toggled>
            {(open, setOpen) => (
                <NewTaskDialog
                    open={open}
                    onOpenChange={setOpen}
                    projects={[project]}
                    flowsFor={() => []}
                    defaultProjectId="web"
                    // The owner forgets the parent along with closing.
                    parentId={open ? "parent" : null}
                    onSubmit={async () => {}}
                />
            )}
        </Toggled>,
    );
    const shown = live().textContent;
    expect(shown).toContain("New Subtask");
    await click("Cancel");
    expect(ghost().textContent).toBe(shown);
});

test("Connect keeps what was typed while it fades, and reopens empty", async () => {
    await render(
        <Toggled>
            {(open, setOpen) => <ConnectBackendDialog open={open} onOpenChange={setOpen} />}
        </Toggled>,
    );
    await type("connect-backend-host", "desktop.lan");
    await type("connect-backend-user", "me");
    await click("Cancel");
    expect(fieldValues(ghost())).toEqual(["desktop.lan", "me", "", "", ""]);
    await reopen();
    expect(fieldValues(live())).toEqual(["", "", "", "", ""]);
});

test("Add Project keeps its path and error while it fades, and reopens empty", async () => {
    await render(
        <Toggled>
            {(open, setOpen) => (
                <NewProjectDialog
                    open={open}
                    onOpenChange={setOpen}
                    onSubmit={() => {}}
                    // The owner clears the error along with closing.
                    error={open ? "Not a folder" : null}
                />
            )}
        </Toggled>,
    );
    await type("new-project-path", "/tmp/nowhere");
    await click("Cancel");
    expect(fieldValues(ghost())).toEqual(["/tmp/nowhere"]);
    expect(ghost().textContent).toContain("Not a folder");
    await reopen();
    expect(fieldValues(live())).toEqual([""]);
});

test("Commit keeps its message while it fades, and reopens empty", async () => {
    const status = {
        branch: "main",
        stagedFiles: [],
        unstagedFiles: [{ path: "a.ts", status: "modified", staged: false }],
        ahead: 0,
        behind: 2,
    };
    const request = <T,>() => Promise.resolve({ status } as T);
    const checkPr = () =>
        Promise.resolve({ status: "none" as const, provider: "github" as const, pr: null });
    await render(
        <Toggled>
            {(open, setOpen) => (
                <CommitDialogBody
                    open={open}
                    onOpenChange={setOpen}
                    repoPath="/tmp/web"
                    sessionOwner={{ projectId: "web" }}
                    backendId="local"
                    defaultAgent="claude"
                    request={request}
                    checkPr={checkPr}
                    createSession={() => Promise.resolve("s1")}
                />
            )}
        </Toggled>,
    );
    await type("commit-message", "Fix the modal");
    const shown = live().textContent;
    expect(shown).toContain("2 remote commits");
    await click("Cancel");
    expect(fieldValues(ghost())).toEqual(["Fix the modal"]);
    expect(ghost().textContent).toBe(shown);
    await reopen();
    expect(fieldValues(live())).toEqual([""]);
});

test("deleting an account keeps its name in the question", async () => {
    const account: AgentAccount = { id: "a1", name: "Work", homeDir: "/tmp/work" };
    await render(
        <AgentAccountsSection
            agent="claude"
            accounts={[account]}
            defaultAccount="default"
            onUpdate={() => Promise.resolve()}
        />,
    );
    const remove = document.querySelector<HTMLElement>('button[aria-label*="elete" i]');
    if (!remove) throw new Error("no delete button");
    await act(async () => remove.click());
    expect(live().textContent).toContain('"Work"');
    await click("Cancel");
    expect(ghost().textContent).toContain('Delete account "Work"?');
});

/** A reply that arrives after its dialog was closed belongs to nobody. */
test("a push that fails after closing leaves the next commit draft alone", async () => {
    let failPush: (error: Error) => void = () => {};
    const status = {
        branch: "main",
        stagedFiles: [],
        unstagedFiles: [{ path: "a.ts", status: "modified", staged: false }],
        ahead: 0,
        behind: 0,
    };
    const request = <T,>(type: string): Promise<T> => {
        if (type === MSG.GIT_PUSH) return new Promise((_, reject) => (failPush = reject));
        if (type === MSG.GIT_COMMIT) return Promise.resolve({ message: "Old" } as T);
        return Promise.resolve({ status } as T);
    };
    const checkPr = () =>
        Promise.resolve({ status: "none" as const, provider: "github" as const, pr: null });
    await render(
        <Toggled>
            {(open, setOpen) => (
                <CommitDialogBody
                    open={open}
                    onOpenChange={setOpen}
                    repoPath="/tmp/web"
                    sessionOwner={{ projectId: "web" }}
                    backendId="local"
                    defaultAgent="claude"
                    request={request}
                    checkPr={checkPr}
                    createSession={() => Promise.resolve("s1")}
                />
            )}
        </Toggled>,
    );
    await type("commit-message", "Old");
    await act(async () => document.getElementById("commit-push")?.click());
    await click("Commit & Push");
    await click("Cancel");
    await reopen();
    await type("commit-message", "New");
    await act(async () => failPush(new Error("rejected")));
    expect(fieldValues(live())).toEqual(["New"]);
    expect(live().textContent).not.toContain("rejected");
});

test("a status that arrives after closing leaves the next commit's options alone", async () => {
    const status = {
        branch: "main",
        stagedFiles: [],
        unstagedFiles: [{ path: "a.ts", status: "modified", staged: false }],
        ahead: 0,
        behind: 0,
    };
    let failed = false;
    let answerLate: () => void = () => {};
    const request = <T,>(type: string): Promise<T> => {
        if (type === MSG.GIT_COMMIT) {
            failed = true;
            return Promise.reject(new Error("hook failed"));
        }
        if (failed) {
            // The read that follows a failure. Something landed in between.
            failed = false;
            return new Promise((resolve) => {
                answerLate = () => resolve({ status: { ...status, ahead: 1 } } as T);
            });
        }
        return Promise.resolve({ status } as T);
    };
    const checkPr = () =>
        Promise.resolve({ status: "none" as const, provider: "github" as const, pr: null });
    await render(
        <Toggled>
            {(open, setOpen) => (
                <CommitDialogBody
                    open={open}
                    onOpenChange={setOpen}
                    repoPath="/tmp/web"
                    sessionOwner={{ projectId: "web" }}
                    backendId="local"
                    defaultAgent="claude"
                    request={request}
                    checkPr={checkPr}
                    createSession={() => Promise.resolve("s1")}
                />
            )}
        </Toggled>,
    );
    await type("commit-message", "Old");
    await click("Commit");
    await click("Cancel");
    await reopen();
    await act(async () => document.getElementById("commit-push")?.click());
    await act(async () => answerLate());
    expect(document.getElementById("commit-push")?.getAttribute("aria-checked")).toBe("true");
});

test("a machine added after closing leaves the next draft open", async () => {
    const bridge = window.taskflow;
    let added: () => void = () => {};
    const stub: Pick<NonNullable<Window["taskflow"]>, "addBackend"> = {
        addBackend: () =>
            new Promise((resolve) => {
                added = () =>
                    resolve({ id: "old" } as Awaited<
                        ReturnType<NonNullable<Window["taskflow"]>["addBackend"]>
                    >);
            }),
    };
    window.taskflow = stub as NonNullable<Window["taskflow"]>;
    const { refresh, attach } = useBackendStore.getState();
    const attached: string[] = [];
    useBackendStore.setState({
        refresh: () => Promise.resolve(),
        attach: (id: string) => {
            attached.push(id);
            return Promise.resolve(null);
        },
    });
    try {
        await render(
            <Toggled>
                {(open, setOpen) => <ConnectBackendDialog open={open} onOpenChange={setOpen} />}
            </Toggled>,
        );
        await type("connect-backend-host", "old.lan");
        await click("Connect");
        await click("Cancel");
        await reopen();
        await type("connect-backend-host", "new.lan");
        await act(async () => added());
        expect(fieldValues(live())[0]).toBe("new.lan");
        // The machine was still added, so it still connects.
        expect(attached).toEqual(["old"]);
    } finally {
        window.taskflow = bridge;
        useBackendStore.setState({ refresh, attach });
    }
});
