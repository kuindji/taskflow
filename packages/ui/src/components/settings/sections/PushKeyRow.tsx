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

const INTRO =
    "Lets this Mac notify your phone while the app is closed. Create an APNs key for all topics at developer.apple.com → Certificates, Identifiers & Profiles → Keys. It needs a paid developer account and must belong to the team that signed the app.";
const UNSUPPORTED = "Push keys are kept in the macOS Keychain, so this needs a Mac.";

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

/** The key for Apple's push service. A machine has a key of its own, so each starts afresh. */
export function PushKeyRow(props: PushKeyRowProps) {
    return <PushKeySettings key={props.backendId} {...props} />;
}

function PushKeySettings({ backendId, transport }: PushKeyRowProps) {
    const [status, setStatus] = useState<PushKeyStatus | null>(null);
    const [replacing, setReplacing] = useState(false);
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

    const showReplace = (next: boolean) => {
        setReplacing(next);
        setError(null);
        setResults([]);
    };

    if (!status) return <PushKeyIntro text={INTRO} />;
    if (status.state === "unsupported") return <PushKeyIntro text={UNSUPPORTED} />;

    const hasKey = status.state !== "none";
    return (
        <div ref={rowRef} className="flex flex-col gap-2">
            <PushKeyIntro text={INTRO} />

            {!hasKey || replacing ? (
                <PushKeyForm
                    busy={busy}
                    onFileRefused={setError}
                    onSave={async (readKey) => {
                        const saved = await run(async () =>
                            changeKey(MSG.PUSH_KEY_SET, await readKey()),
                        );
                        if (saved) setReplacing(false);
                    }}
                    onCancel={hasKey ? () => showReplace(false) : undefined}
                />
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
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={busy}
                                onClick={() => void sendTest()}>
                                Send test
                            </Button>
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
                            onClick={() => showReplace(true)}>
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

function PushKeyIntro({ text }: { text: string }) {
    return (
        <div className="flex flex-col gap-0.5">
            <span className="text-secondary-foreground text-[13px] font-medium">Push key</span>
            <p className="text-muted-foreground text-[12px]">{text}</p>
        </div>
    );
}

interface PushKeyFormProps {
    busy: boolean;
    onFileRefused: (message: string | null) => void;
    /** `readKey` reads the file, so that its text is only held while it is sent. */
    onSave: (readKey: () => Promise<PushKeySetPayload>) => Promise<void>;
    onCancel?: () => void;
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
            {onCancel && (
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={onCancel}>
                    Cancel
                </Button>
            )}
        </form>
    );
}
