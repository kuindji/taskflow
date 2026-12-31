import { useCallback, useEffect, useRef, useState } from "react";
import {
    MSG,
    type PushKeySetPayload,
    type PushKeyStatus,
    type PushTestResponse,
} from "@taskflow/shared";
import { Button } from "@/components/ui/button";
import { SettingInput } from "@/components/settings/SettingInput";
import type { MobileAccessTransport } from "./MobileAccessSection";

/** Apple's files are about 260 bytes. */
const MAX_FILE_BYTES = 10 * 1024;

const CREATE_KEY =
    "Create an APNs key for all topics at developer.apple.com → Certificates, Identifiers & Profiles → Keys. It needs a paid developer account and must belong to the team that signed the app.";
const WITH_KEY = `Lets this Mac notify your phone while the app is closed. ${CREATE_KEY}`;
const RELAY = "Notifications go through Taskflow's relay, which can't read them.";
const WITHOUT_KEY = `${RELAY} Add your own key only if you build the iPhone app yourself.`;

interface PushKeyRowProps {
    backendId: string;
    transport: MobileAccessTransport;
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** The key ID in the name Apple gives the file, `AuthKey_ABC123DEFG.p8`. */
function keyIdFromFileName(name: string): string | null {
    return /^AuthKey_([A-Z0-9]{10})\b/i.exec(name)?.[1] ?? null;
}

/** How a machine notifies phones. Each has a key of its own or none, so each starts afresh. */
export function PushKeyRow(props: PushKeyRowProps) {
    return <PushKeySettings key={props.backendId} {...props} />;
}

function PushKeySettings({ backendId, transport }: PushKeyRowProps) {
    const [status, setStatus] = useState<PushKeyStatus | null>(null);
    const [editing, setEditing] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [results, setResults] = useState<PushTestResponse["results"]>([]);

    const readStatus = useCallback(async () => {
        try {
            setStatus(await transport.sendRequest<PushKeyStatus>(backendId, MSG.PUSH_KEY_STATUS));
        } catch (err) {
            setStatus({ state: "error", message: messageOf(err) });
        }
    }, [backendId, transport]);

    useEffect(() => {
        void readStatus();
    }, [readStatus]);

    // The row is the dialog's last: an answer would appear below what is in view.
    const rowRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (error || results.length > 0) rowRef.current?.scrollIntoView({ block: "nearest" });
    }, [error, results]);

    /** One at a time. Resolves to whether it worked. */
    async function run(step: () => Promise<void>): Promise<boolean> {
        setBusy(true);
        setError(null);
        setResults([]);
        try {
            await step();
            return true;
        } catch (err) {
            setError(messageOf(err));
            return false;
        } finally {
            setBusy(false);
        }
    }

    async function changeKey(type: string, payload?: PushKeySetPayload) {
        try {
            setStatus(await transport.sendRequest<PushKeyStatus>(backendId, type, payload));
        } catch (err) {
            // A change that failed can still have left another key than before.
            await readStatus();
            throw err;
        }
    }

    const sendTest = () =>
        run(async () => {
            const answer = await transport.sendRequest<PushTestResponse>(backendId, MSG.PUSH_TEST);
            setResults(answer.results);
        });

    const showForm = (next: boolean) => {
        setEditing(next);
        setError(null);
        setResults([]);
    };

    if (!status) return null;

    const hasKey = status.state === "set" || status.state === "error";
    const testButton = (
        <Button variant="outline" size="sm" disabled={busy} onClick={() => void sendTest()}>
            Send test
        </Button>
    );
    return (
        <div ref={rowRef} className="flex flex-col gap-2">
            <div className="flex flex-col gap-0.5">
                <span className="text-secondary-foreground text-[13px] font-medium">
                    {hasKey ? "Push key" : "Notifications"}
                </span>
                <p className="text-muted-foreground text-[12px]">
                    {hasKey ? WITH_KEY : status.state === "none" ? WITHOUT_KEY : RELAY}
                </p>
            </div>

            {editing ? (
                <PushKeyForm
                    busy={busy}
                    onFileRefused={setError}
                    onSave={async (readKey) => {
                        const saved = await run(async () =>
                            changeKey(MSG.PUSH_KEY_SET, await readKey()),
                        );
                        if (saved) setEditing(false);
                    }}
                    onCancel={() => showForm(false)}
                />
            ) : !hasKey ? (
                <div className="flex flex-wrap items-center gap-1.5">
                    {testButton}
                    {status.state === "none" && (
                        <Button
                            variant="outline"
                            size="sm"
                            disabled={busy}
                            onClick={() => showForm(true)}>
                            Add your own key
                        </Button>
                    )}
                </div>
            ) : (
                <div className="flex flex-wrap items-center justify-between gap-2">
                    {status.state === "set" ? (
                        <p className="text-foreground text-[12px]">
                            {`Key ${status.keyId}, team ${status.teamId}. Kept in this Mac's Keychain.`}
                        </p>
                    ) : (
                        <p className="text-destructive text-[12px]">{status.message}</p>
                    )}
                    <div className="flex items-center gap-1.5">
                        {status.state === "set" ? (
                            testButton
                        ) : (
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={busy}
                                onClick={() => void run(readStatus)}>
                                Try again
                            </Button>
                        )}
                        <Button
                            variant="outline"
                            size="sm"
                            disabled={busy}
                            onClick={() => showForm(true)}>
                            Replace
                        </Button>
                        <Button
                            variant="destructive"
                            size="sm"
                            disabled={busy}
                            onClick={() => void run(() => changeKey(MSG.PUSH_KEY_REMOVE))}>
                            Remove
                        </Button>
                    </div>
                </div>
            )}

            {editing && !hasKey && (
                <p className="text-muted-foreground text-[12px]">{CREATE_KEY}</p>
            )}

            {error && (
                <p role="alert" className="text-destructive text-[12px]">
                    {error}
                </p>
            )}
            {results.length > 0 && (
                <ul role="status" className="flex flex-col gap-0.5 text-[12px]">
                    {results.map(({ deviceName, ok, message }, index) => (
                        <li
                            // Two phones can have one name.
                            key={index}
                            className={ok ? "text-muted-foreground" : "text-destructive"}>
                            {`${deviceName}: ${ok ? "sent" : (message ?? "not sent")}`}
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

interface PushKeyFormProps {
    busy: boolean;
    onFileRefused: (message: string | null) => void;
    /** `readKey` reads the file, so that its text is only held while it is sent. */
    onSave: (readKey: () => Promise<PushKeySetPayload>) => Promise<void>;
    onCancel: () => void;
}

function PushKeyForm({ busy, onFileRefused, onSave, onCancel }: PushKeyFormProps) {
    const [file, setFile] = useState<File | null>(null);
    const [keyId, setKeyId] = useState("");
    const [teamId, setTeamId] = useState("");
    const fileInputRef = useRef<HTMLInputElement>(null);

    function chooseFile(chosen: File | undefined) {
        if (!chosen) return;
        const fits = chosen.size <= MAX_FILE_BYTES;
        onFileRefused(fits ? null : "That file isn't an Apple push key");
        setFile(fits ? chosen : null);
        const named = fits ? keyIdFromFileName(chosen.name) : null;
        if (named) setKeyId(named);
    }

    async function save() {
        if (!file || busy) return;
        await onSave(async () => ({ p8: await file.text(), keyId, teamId }));
        setFile(null);
    }

    return (
        <form
            className="flex flex-wrap items-center gap-1.5"
            onSubmit={(event) => {
                event.preventDefault();
                void save();
            }}>
            <input
                ref={fileInputRef}
                type="file"
                accept=".p8"
                hidden
                onChange={(event) => {
                    chooseFile(event.target.files?.[0]);
                    // The same file can be chosen again.
                    event.target.value = "";
                }}
            />
            <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => fileInputRef.current?.click()}>
                <span className="max-w-[200px] truncate">{file?.name ?? "Choose .p8 file"}</span>
            </Button>
            <SettingInput
                aria-label="Key ID"
                placeholder="Key ID"
                className="w-[110px] font-mono"
                autoComplete="off"
                spellCheck={false}
                disabled={busy}
                value={keyId}
                onChange={(event) => setKeyId(event.target.value)}
            />
            <SettingInput
                aria-label="Team ID"
                placeholder="Team ID"
                className="w-[110px] font-mono"
                autoComplete="off"
                spellCheck={false}
                disabled={busy}
                value={teamId}
                onChange={(event) => setTeamId(event.target.value)}
            />
            <Button
                type="submit"
                size="sm"
                disabled={busy || !file || !keyId.trim() || !teamId.trim()}>
                Save
            </Button>
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onCancel}>
                Cancel
            </Button>
        </form>
    );
}
