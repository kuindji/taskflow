# Section 1: Shared types and private files

## Task 1.1: Types, validation and message format

**Files:** Create `packages/shared/src/types/secret-request.ts`, `packages/shared/src/utils/secret-request.ts` with `secret-request.test.ts`, `packages/shared/src/utils/taskflow-tool-name.ts`. Modify `packages/shared/src/types/sdk.ts` (add both items to `SdkTurnItem`, `openSecretRequests` to `SdkSessionSnapshot`), `packages/shared/src/utils/html-render/reference.ts` (use the moved `isToolName`), `packages/shared/src/constants.ts` (`SDK_SESSION_ANSWER_SECRET: "sdk-session:answer-secret"`), the package's index files.

**Produces:**

```ts
// types/secret-request.ts
interface SecretRequestField { name: string; label: string; placeholder?: string; secret?: boolean; optional?: boolean }
interface SecretRequestDetails { label: string; reason: string; url?: string; placeholder?: string; fields?: SecretRequestField[] }
type SecretRequestStatus = "pending" | "saved" | "declined" | "cancelled";
/** How far an answer got. "sending": handed over, no sign of the agent yet. "unconfirmed": it may not have reached the agent. */
type SecretAnswerDelivery = "sending" | "queued" | "sent" | "unconfirmed";
interface SdkSecretRequestItem extends SdkTurnItemBase, SecretRequestDetails {
    kind: "secret_request";
    status: SecretRequestStatus;
    /** Only when saved or declined. */
    delivery?: SecretAnswerDelivery;
    /** Paths by key, only when saved. */
    files?: Record<string, string>;
}
/** Stands in the chat for the message that carries a late answer. Doesn't say that it arrived. */
interface SdkSecretAnswerItem extends SdkTurnItemBase { kind: "secret_answer"; requestId: string; label: string; answer: "saved" | "declined" }
/** `values` is keyed by field name; a request without fields uses the key "value". The last two are for an unconfirmed answer. */
type SecretRequestReply = { type: "save"; values: Record<string, string> } | { type: "decline" } | { type: "resend" } | { type: "dismiss" };
interface SdkSessionAnswerSecretPayload { sessionId: string; requestId: string; reply: SecretRequestReply }

// SdkSessionSnapshot gains
openSecretRequests?: SdkSecretRequestItem[]; // pending or unconfirmed; absent when there are none

// utils/secret-request.ts
const REQUEST_SECRET_TOOL_NAME = "request_secret";
const SINGLE_SECRET_KEY = "value";
function isRequestSecretToolName(toolName: string): boolean;
/** Pending, or answered but unconfirmed: the owner has something to do. */
function isOpenSecretRequest(item: SdkSecretRequestItem): boolean;
/** Throws an Error whose message tells the agent what to fix. */
function parseSecretRequestDetails(args: unknown): SecretRequestDetails;
/** Normalized values, or an Error naming the field. The message never contains a value. */
function readSecretValues(details: SecretRequestDetails, reply: unknown): Record<string, string>;
function secretRequestInputs(details: SecretRequestDetails): { key: string; label: string; placeholder: string; secret: boolean; optional: boolean }[];
/** The link and the text around it, so the reason reads as one sentence. */
function secretRequestReasonParts(details: SecretRequestDetails): { before: string; link: { href: string; host: string } | null; after: string };
function secretAnswerMessage(request: SdkSecretRequestItem): string;
function readSecretAnswerMessage(text: string): { requestId: string; label: string; answer: "saved" | "declined" } | null;
```

Limits: `label`, field `label` and `placeholder` one line, up to 200 characters; `reason` up to 2000; field `name` matches `/^[A-Za-z][A-Za-z0-9_]{0,31}$/` and is unique; `url` is http(s) with a host, up to 2000 characters. The details as JSON are at most 16 KB, so five cards always fit into a snapshot. Port `secretRequestPageUrl` and `secretRequestReasonParts` from t3code's `packages/contracts/src/secretRequest.ts` and `packages/client-runtime/src/secretRequest.ts`, without the translation layer.

Exact late messages:

```
[request_secret <request id>] OPENAI_API_KEY: saved
value: `/path/to/file`
Read a file only inside the command that needs it. Pass the value through the environment or stdin, not as an argument, for example OPENAI_API_KEY="$(cat <file>)" bun test. Never print it. The files are deleted 24 hours after they were saved.
```
```
[request_secret <request id>] OPENAI_API_KEY: declined
Don't ask for it again, in the chat or elsewhere. Say what is blocked and go on without it.
```

The sentence about reading a file is one exported constant; the tool description (3.3) uses it too. With fields there is one `name: \`path\`` line per answered field.

- [ ] **Step 1: Failing tests.** Tool names: `request_secret`, `mcp__taskflow__request_secret`, `taskflow/request_secret`, `taskflow_request_secret`, `taskflow.request_secret` match; `my_request_secret` doesn't; the HTML tool helpers still pass their tests. Details: a missing reason, a two-line label, 9 fields, duplicate names, `url: "javascript:alert(1)"` and `url: "file:///x"`, a URL of 2001 characters and details above 16 KB throw; a full valid input comes back unchanged. Values: `"abc\n"` → `"abc"`, `" a b "` stays, `"a\nb"` throws, 4097 characters throw, an empty required field throws, an empty optional one is left out, all-optional and all empty throws, an unknown key throws, a field named `constructor` works. Every thrown message is checked not to contain the value. Messages: both formats exactly as above; `readSecretAnswerMessage` reads them back, with labels that contain `: saved`, and returns null for ordinary text and for text that has the format only on its second line. Reason parts: t3code's cases for `secretRequestReasonParts` in `secretRequest.test.ts`.
- [ ] **Step 2:** Run `bun test packages/shared/src/utils/secret-request.test.ts`, expect failures. **Step 3:** Implement. **Step 4:** Tests and `bun run typecheck` pass. Adding the item kinds may break exhaustive switches; give each one its harmless default here, the real rendering comes in Sections 4 and 5.
- [ ] **Step 5:** Commit `feat(shared): describe an agent's request for a key`.

## Task 1.2: Private files

**Files:** Create `packages/backend/src/services/secrets/secret-files.ts` and `__tests__/secret-files.test.ts`.

**Produces:**

```ts
interface SecretFiles {
    /** One file per entry; on any failure none is left behind. Returns absolute paths by key. */
    save(values: Record<string, string>): Promise<Record<string, string>>;
    exist(paths: string[]): Promise<boolean>;
    remove(paths: string[]): Promise<void>;
    sweep(): Promise<number>;
    /** Sweeps now and every hour. Returns the stop function. */
    start(): () => void;
}
function createSecretFiles(deps: { dir: string; now?: () => number }): SecretFiles;
```

Write to `<name>.partial` with flag `wx` and mode `0600`, then rename. Create the folder `0700` and tighten it if it exists with wider rights. `remove` and `sweep` only touch names matching `/^[0-9a-f]{32}(\.partial)?$/` inside `dir`; age comes from the file's modification time. The timer is `unref`ed.

The folder gets a `.gitignore` with `*`: if the owner's config folder is a repository, no `git add .` picks up a key.

- [ ] **Step 1: Failing tests** in a temp folder. Content is exactly the value; modes are `0600` and `0700` (skipped on Windows), also for a folder that was `0755`; two saves never share a path; a save whose second write fails leaves no file; `sweep` at 24 h + 1 s removes the file, at 23 h keeps it, removes an old `.partial`, and leaves `.gitignore`, `notes.txt` and subfolders alone; a missing folder sweeps to 0; `remove` ignores a path outside `dir`.
- [ ] **Step 2:** Implement, tests pass.
- [ ] **Step 3:** Commit `feat(backend): keep answers to key requests in private files`.

## Task 1.3: Keep Taskflow's own file views out of the folder

A project can contain the config folder, for example a home folder or `~/.config`.

**Files:** Modify `packages/backend/src/config.ts` (`secretsDir: join(baseDir, "secrets")`), `utils/path-validation.ts`, `handlers/search.ts`; tests next to theirs.

- `assertWorkspacePath`, `assertMutableWorkspacePath` and `assertMutableWorkspaceEntry` refuse the folder and everything in it, after symlinks are resolved, with the message they use for paths outside a workspace. That covers opening, previews, downloads and renames. The folder's name may still show in a tree.
- `buildRgArgs` adds a glob, after the owner's own patterns, that leaves the folder out when the searched path contains it.

- [ ] **Step 1: Failing tests.** A workspace that contains a temporary config folder with a made-up value in `secrets/`: reading the file directly and through a symlink is refused, a search for the value finds nothing, also with an include pattern of `**`, and other files in the config folder still work.
- [ ] **Step 2:** Implement, tests pass. **Step 3:** Commit `fix(backend): keep saved keys out of file views and search`.
